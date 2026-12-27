package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func tabSearchDaemon(t *testing.T, ids []string, list func(string, object) object) (config, <-chan object) {
	t.Helper()
	var profiles []object
	for _, id := range ids {
		profiles = append(profiles, object{"extensionId": value(id), "accessEnabled": value(true)})
	}
	return mcpTestDaemon(t, func(request object) object {
		if request.text("method") == "health.ping" {
			return success("", object{"connectedExtensions": value(profiles)})
		}
		params := request.object("params")
		if params["limit"] == nil || params.number("limit") > 100 {
			return failure("", "RESULT_TOO_LARGE", "Unbounded tab search exceeds the token budget.")
		}
		if params.text("query") != "https" || params["offset"] == nil || params.number("limit") < 1 {
			return failure("", "INVALID_REQUEST", "Expected a bounded search.")
		}
		return list(request.object("meta").text("target_extension"), params)
	})
}

func tabSearchResponse(params object, total int, active bool) object {
	offset, limit := int(params.number("offset")), int(params.number("limit"))
	rows := []object{}
	for i := offset; i < min(total, offset+limit); i++ {
		rows = append(rows, object{"tabId": value(i + 1), "active": value(active && i == 0)})
	}
	return success("", object{"tabs": value(rows), "filtered": value(true), "pagination": value(object{"offset": value(offset), "totalCount": value(total)})})
}

func tabSearchSession(t *testing.T, cfg config) *mcpSession {
	t.Helper()
	s := &mcpSession{config: cfg}
	t.Cleanup(func() {
		for _, client := range s.clients {
			client.close()
		}
	})
	return s
}

func tabSearchRecords(t *testing.T, result object, key string) []object {
	t.Helper()
	var records []object
	if err := json.Unmarshal(result[key], &records); err != nil {
		t.Fatal(err)
	}
	return records
}

func tabSearchPage(t *testing.T, s *mcpSession, params object) object {
	t.Helper()
	args := object{"method": value("tabs.list"), "params": value(params), "resultMode": value("data"), "budgetPreset": value("normal")}
	response, err := s.handleTool(context.Background(), "browser_call", args, "modern")
	if err != nil || response.boolean("isError") {
		t.Fatalf("search failed: %v %s", err, value(response))
	}
	return response.object("structuredContent").object("data")
}

func TestMCPTabSearchBoundedProfilePrefixes(t *testing.T) {
	for _, offset := range []int{0, 120} {
		window := tabWindow{offset, 30}
		cfg, requests := tabSearchDaemon(t, []string{"large", "small"}, func(profile string, params object) object {
			// A default preview fits the simulated budget, an unpaged response doesn't.
			if offset == 0 && params.number("limit") > 30 {
				return failure("", "RESULT_TOO_LARGE", "Token budget exceeded.")
			}
			if profile == "large" {
				return tabSearchResponse(params, 250, false)
			}
			return tabSearchResponse(params, 40, true)
		})
		params := object{"query": value("https")}
		if offset > 0 {
			params["offset"], params["limit"] = value(offset), value(30)
		}
		result := tabSearchPage(t, tabSearchSession(t, cfg), params)
		rows := tabSearchRecords(t, result, "tabs")
		if !result.boolean("filtered") || result.boolean("partial") || len(rows) != 30 {
			t.Fatalf("incomplete search: %s", value(result))
		}
		page := result.object("pagination")
		if page.number("offset") != int64(offset) || page.number("nextOffset") != int64(offset+30) || page.number("totalCount") != 290 || page.number("omittedCount") != 260 || !page.boolean("truncated") || page.number("returnedCount") != 30 {
			t.Fatalf("wrong page: %s", value(page))
		}
		profiles := tabSearchRecords(t, result, "profiles")
		if len(profiles) != 2 || profiles[0].number("tabCount") != 250 || profiles[1].number("tabCount") != 40 {
			t.Fatalf("wrong profile counts: %s", value(profiles))
		}
		for i, row := range rows {
			id, profile := offset+i, "large"
			if id == 0 {
				id, profile = 1, "small"
			}
			if row.number("tabId") != int64(id) || row.text("extensionId") != profile {
				t.Fatalf("offset %d row %d: %s", offset, i, value(row))
			}
		}
		calls := map[string][]tabWindow{}
		for len(requests) > 0 {
			request := <-requests
			if request.text("method") == "tabs.list" {
				profile := request.object("meta").text("target_extension")
				p := request.object("params")
				calls[profile] = append(calls[profile], tabWindow{int(p.number("offset")), int(p.number("limit"))})
			}
		}
		wantLarge, wantSmall := []tabWindow{window}, []tabWindow{window}
		if offset == 120 {
			wantLarge, wantSmall = []tabWindow{{0, 100}, {100, 50}}, []tabWindow{{0, 100}}
		}
		if !slices.Equal(calls["large"], wantLarge) || !slices.Equal(calls["small"], wantSmall) {
			t.Fatalf("offset %d: unexpected chunk requests: %v", offset, calls)
		}
	}
}

func TestMCPTabSearchDiscardsFailedProfiles(t *testing.T) {
	ids := []string{"late", "denied", "legacy", "good"}
	cfg, _ := tabSearchDaemon(t, ids, func(profile string, params object) object {
		switch profile {
		case "late":
			if params.number("offset") == 0 {
				return tabSearchResponse(params, 200, true)
			}
			return failure("", "RESULT_TOO_LARGE", "Next page exceeds budget.")
		case "denied":
			return failure("", "ACCESS_DENIED", "Window closed.")
		case "legacy":
			return success("", object{"tabs": value(testTabList(1))})
		default:
			// This peer confirms the query but supplies no pagination metadata.
			return success("", object{"tabs": value(testTabList(125)), "filtered": value(true)})
		}
	})
	result := tabSearchPage(t, tabSearchSession(t, cfg), object{"query": value("https"), "offset": value(120), "limit": value(30)})
	rows, profiles := tabSearchRecords(t, result, "tabs"), tabSearchRecords(t, result, "profiles")
	page := result.object("pagination")
	if !result.boolean("partial") || !result.boolean("filtered") || len(rows) != 5 || page.number("totalCount") != 125 || string(page["nextOffset"]) != "null" || len(profiles) != len(ids) {
		t.Fatalf("incorrect partial page: %s", value(result))
	}
	for i, row := range rows {
		if row.text("extensionId") != "good" || row.number("tabId") != int64(121+i) {
			t.Fatalf("failed profile shifted page: %s", value(row))
		}
	}
	for i, code := range []string{"RESULT_TOO_LARGE", "ACCESS_DENIED", "INVALID_REQUEST"} {
		if profiles[i].boolean("ok") || profiles[i].number("tabCount") != 0 || profiles[i].object("error").text("code") != code {
			t.Fatalf("incorrect failure record: %s", value(profiles[i]))
		}
	}
	if profiles[3].number("tabCount") != 125 || profiles[3].text("tabCountSource") != "returnedTabs" {
		t.Fatalf("missing fallback count: %s", value(profiles[3]))
	}
}

func TestMCPDestinationTabSearchPrefixes(t *testing.T) {
	local, _ := tabSearchDaemon(t, []string{"first"}, func(_ string, params object) object {
		return tabSearchResponse(params, 125, false)
	})
	remote, _ := tabSearchDaemon(t, []string{"second", "late"}, func(profile string, params object) object {
		if profile == "late" && params.number("offset") != 0 {
			return failure("", "ACCESS_DENIED", "Window closed during discovery.")
		}
		return tabSearchResponse(params, 200, profile == "second")
	})
	configureMCPTestRemote(t, local, remote)
	s := tabSearchSession(t, local)
	for _, offset := range []int{0, 120} {
		args := object{"action": value("list"), "query": value("https"), "offset": value(offset), "limit": value(10)}
		response, err := s.handleTool(context.Background(), "browser_tabs", args, "modern")
		if err != nil || response.boolean("isError") {
			t.Fatalf("destination listing failed: %v %s", err, value(response))
		}
		result := response.object("structuredContent")
		destinations := tabSearchRecords(t, result, "destinations")
		rows := tabSearchRecords(t, result, "tabs")
		partial := offset != 0
		remoteTotal := int64(400)
		if partial {
			remoteTotal = 200
		}
		page := result.object("pagination")
		if len(rows) != 10 || !result.boolean("filtered") || result.boolean("partial") != partial || page.number("totalCount") != 125+remoteTotal || page.number("nextOffset") != int64(offset+10) {
			t.Fatalf("wrong destination page: %s", value(result))
		}
		if len(destinations) != 2 || destinations[0].number("tabCount") != 125 || destinations[1].number("tabCount") != remoteTotal || destinations[1].boolean("ok") == partial {
			t.Fatalf("wrong destination counts: %s", value(destinations))
		}
		content := tabSearchRecords(t, response, "content")
		if summary := content[0].text("text"); !strings.HasPrefix(summary, "Listed "+fmt.Sprint(125+remoteTotal)+" matching tab(s) across 2 destination(s)") || !strings.HasSuffix(summary, "Keep the same query and follow pagination.nextOffset until null to retrieve remaining matches.") {
			t.Fatalf("destination summary does not describe matches: %q", summary)
		}
		if partial {
			profiles := tabSearchRecords(t, destinations[1], "profiles")
			if len(profiles) != 2 || profiles[1].object("error").text("code") != "ACCESS_DENIED" || profiles[1].number("tabCount") != 0 {
				t.Fatalf("missing remote profile failure: %s", value(profiles))
			}
		}
		for i, row := range rows {
			id, route := offset+i, "local"
			switch {
			case id == 0:
				id, route = 1, "remote"
			case id > 125:
				id, route = id-124, "remote"
			}
			if row.number("tabId") != int64(id) || row.text("destinationId") != route {
				t.Fatalf("offset %d row %d: %s", offset, i, value(row))
			}
		}
	}
}

func TestMCPTabSearchImplicitRouteForwardsPage(t *testing.T) {
	cfg, _ := tabSearchDaemon(t, nil, func(_ string, params object) object {
		if params.number("offset") != 120 || params.number("limit") != 7 {
			return failure("", "INVALID_REQUEST", "Single profile should receive the requested page directly.")
		}
		return tabSearchResponse(params, 250, false)
	})
	result := tabSearchPage(t, tabSearchSession(t, cfg), object{"query": value("https"), "offset": value(120), "limit": value(7)})
	rows := tabSearchRecords(t, result, "tabs")
	if len(rows) != 7 || rows[0].number("tabId") != 121 || result.object("pagination").number("totalCount") != 250 {
		t.Fatalf("wrong implicit route page: %s", value(result))
	}
}

func TestTabQueryErrorMatchesExtensionRules(t *testing.T) {
	// U+0085 is Unicode whitespace that String.prototype.trim keeps.
	for _, query := range []string{"x", " https ", "\u0085", strings.Repeat("é", maxTabQueryLength), strings.Repeat("😀", maxTabQueryLength/2)} {
		if message := tabQueryError(object{"query": value(query)}); message != "" {
			t.Fatalf("valid query %q rejected: %s", query, message)
		}
	}
	if message := tabQueryError(object{}); message != "" {
		t.Fatalf("omitted query rejected: %s", message)
	}
	invalid := []json.RawMessage{
		value(""), value("   "), value("\uFEFF"), value("\u00a0\u3000\u2028"),
		value(strings.Repeat("x", maxTabQueryLength+1)), value(strings.Repeat("😀", maxTabQueryLength/2+1)),
		value(5), json.RawMessage("null"),
	}
	for _, raw := range invalid {
		if message := tabQueryError(object{"query": raw}); !strings.Contains(message, "nonblank string of at most 2048") {
			t.Fatalf("query %s was not rejected: %q", raw, message)
		}
	}
}

func TestMCPTabSearchRejectsBlankQueryBeforeDiscovery(t *testing.T) {
	answer := func(request object) object {
		if request.text("method") == "health.ping" {
			return success("", object{"connectedExtensions": value([]object{{"extensionId": value("only"), "accessEnabled": value(true)}})})
		}
		return tabSearchResponse(request.object("params"), 0, false)
	}
	rejected := func(t *testing.T, response object, err error) {
		t.Helper()
		failure := response.object("structuredContent").object("error")
		if err != nil || !response.boolean("isError") || failure.text("code") != "INVALID_REQUEST" || !strings.HasPrefix(failure.text("message"), "tabs.list query must be a nonblank string") {
			t.Fatalf("blank query was not rejected: %v %s", err, value(response))
		}
	}
	for _, query := range []string{"   ", "\t\u3000\uFEFF"} {
		// Without remotes, browser_tabs and browser_call both reach profile discovery.
		cfg, requests := mcpTestDaemon(t, answer)
		s := tabSearchSession(t, cfg)
		for _, call := range []struct {
			tool string
			args object
		}{
			{"browser_call", object{"method": value("tabs.list"), "params": value(object{"query": value(query)})}},
			{"browser_tabs", object{"action": value("list"), "query": value(query)}},
		} {
			response, err := s.handleTool(context.Background(), call.tool, call.args, "modern")
			rejected(t, response, err)
		}
		if len(requests) != 0 {
			t.Fatalf("blank query reached the daemon: %s", value(<-requests))
		}

		local, localRequests := mcpTestDaemon(t, answer)
		remote, remoteRequests := mcpTestDaemon(t, answer)
		configureMCPTestRemote(t, local, remote)
		response, err := tabSearchSession(t, local).handleTool(context.Background(), "browser_tabs", object{"action": value("list"), "query": value(query)}, "modern")
		rejected(t, response, err)
		if len(localRequests)+len(remoteRequests) != 0 {
			t.Fatal("blank query reached a destination")
		}
	}
}

func TestMCPTabSearchSummariesNameMatchesAndKeepQuery(t *testing.T) {
	for _, tc := range []struct {
		total int
		want  string
	}{
		{5, "Bridge listed 5 matching tab(s)."},
		{25, "Bridge listed 25 matching tab(s); showing 10 at offset 0, 15 omitted. Keep the same query and use tabs.list with limit and offset to retrieve another page."},
	} {
		cfg, _ := tabSearchDaemon(t, []string{"only"}, func(_ string, params object) object {
			return tabSearchResponse(params, tc.total, false)
		})
		args := object{"method": value("tabs.list"), "params": value(object{"query": value("https"), "limit": value(10)})}
		response, err := tabSearchSession(t, cfg).handleTool(context.Background(), "browser_call", args, "modern")
		if err != nil || response.boolean("isError") {
			t.Fatalf("search failed: %v %s", err, value(response))
		}
		if summary := response.object("structuredContent").text("summary"); summary != tc.want {
			t.Fatalf("summary = %q, want %q", summary, tc.want)
		}
	}
}

func TestTabListSummaryKeepsUnfilteredWording(t *testing.T) {
	if got := tabListSummary("30", "1", "10", "29", true, false); got != "Bridge listed 30 tab(s); showing 1 at offset 10, 29 omitted. Use tabs.list with limit and offset to retrieve another page." {
		t.Fatalf("unfiltered truncated summary changed: %q", got)
	}
	if got := tabListSummary("2", "2", "0", "0", false, false); got != "Bridge listed 2 tab(s)." {
		t.Fatalf("unfiltered summary changed: %q", got)
	}
	filtered := success("", object{"tabs": value(testTabList(1)), "filtered": value(true), "pagination": value(object{"totalCount": value(3), "returnedCount": value(1), "offset": value(1), "omittedCount": value(2), "truncated": value(true), "nextOffset": value(2)})})
	if got := cliText(cliSummarize(filtered, "tabs.list", 1700000000000), "summary"); got != "Bridge listed 3 matching tab(s); showing 1 at offset 1, 2 omitted. Keep the same query and use tabs.list with limit and offset to retrieve another page." {
		t.Fatalf("CLI filtered summary = %q", got)
	}
}

func TestCLITabsShortcutJoinsWordsIntoOneLiteralQuery(t *testing.T) {
	method, params, err := buildShortcut("tabs", []string{"ARVO", "SharePoint"})
	if err != nil || method != "tabs.list" || params.text("query") != "ARVO SharePoint" {
		t.Fatalf("tabs shortcut = %s %s %v", method, value(params), err)
	}
	if usage := cliCommandByName("tabs").usage; !strings.Contains(usage, "literal") || !strings.Contains(usage, "phrase") {
		t.Fatalf("tabs usage does not explain literal phrase matching: %q", usage)
	}
}

func TestMCPTabSearchExplicitRawRouteRemainsUnpaged(t *testing.T) {
	cfg, _ := mcpTestDaemon(t, func(request object) object {
		params := request.object("params")
		if request.text("method") != "tabs.list" || params["limit"] != nil || params["offset"] != nil || params.text("query") != "https" {
			return failure("", "INVALID_REQUEST", "Unexpected discovery or pagination on raw targeted read.")
		}
		return success("", object{"tabs": value(testTabList(45)), "filtered": value(true)})
	})
	args := object{"method": value("tabs.list"), "params": value(object{"query": value("https")}), "extensionId": value("known"), "resultMode": value("data")}
	response, err := tabSearchSession(t, cfg).handleTool(context.Background(), "browser_call", args, "modern")
	if err != nil || response.boolean("isError") {
		t.Fatalf("targeted read failed: %v %s", err, value(response))
	}
	result := response.object("structuredContent").object("data")
	if len(tabSearchRecords(t, result, "tabs")) != 45 || result["pagination"] != nil {
		t.Fatalf("raw route was paged: %s", value(result))
	}
}

func TestMCPTabSearchSingleProfileReadsOnlyTheRequestedPage(t *testing.T) {
	cfg, requests := tabSearchDaemon(t, []string{"only"}, func(_ string, params object) object {
		return tabSearchResponse(params, 250, true)
	})
	result := tabSearchPage(t, tabSearchSession(t, cfg), object{"query": value("https"), "offset": value(120), "limit": value(7)})
	rows, page := tabSearchRecords(t, result, "tabs"), result.object("pagination")
	if len(rows) != 7 || rows[0].number("tabId") != 121 || rows[0].text("extensionId") != "only" || page.number("offset") != 120 || page.number("nextOffset") != 127 || page.number("totalCount") != 250 || page.number("omittedCount") != 243 {
		t.Fatalf("wrong page: %s", value(result))
	}
	calls := []tabWindow{}
	for len(requests) > 0 {
		if request := <-requests; request.text("method") == "tabs.list" {
			p := request.object("params")
			calls = append(calls, tabWindow{int(p.number("offset")), int(p.number("limit"))})
		}
	}
	if !slices.Equal(calls, []tabWindow{{120, 7}}) {
		t.Fatalf("read earlier pages again: %v", calls)
	}
	past := tabSearchPage(t, tabSearchSession(t, cfg), object{"query": value("https"), "offset": value(300), "limit": value(7)})
	if len(tabSearchRecords(t, past, "tabs")) != 0 || string(past.object("pagination")["nextOffset"]) != "null" {
		t.Fatalf("wrong page past the end: %s", value(past))
	}
}
