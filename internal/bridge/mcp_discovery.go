package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"sync"
	"unicode"
)

func mcpDescribe(params object) object {
	if _, exists := params["query"]; exists {
		result := searchMethods(params)
		if message := result.text("error"); message != "" {
			return mcpErrorResult("INVALID_REQUEST", message)
		}
		return mcpResult("Matching RPC signatures loaded. Invoke through browser_call using the host-discovered tool path; these are not additional tools.", result, false)
	}
	if params["method"] != nil && params["group"] != nil {
		return mcpErrorResult("INVALID_REQUEST", "protocol.describe accepts either method or group, not both.")
	}
	if params["method"] != nil {
		if method, exists := catalog.Methods[params.text("method")]; exists {
			return mcpResult("Bridge protocol description loaded.", describeMethod(params.text("method"), method), false)
		}
		return mcpErrorResult("INVALID_REQUEST", unknownMethodMessage(params.text("method")))
	}
	groups := map[string][]object{}
	for _, method := range catalog.Methods {
		group := method.text("group")
		groups[group] = append(groups[group], method)
	}
	if params["group"] != nil {
		group := params.text("group")
		methods, exists := groups[group]
		if !exists {
			return mcpErrorResult("INVALID_REQUEST", "Unknown bridge method group: "+group)
		}
		sort.Slice(methods, func(i, j int) bool { return methods[i].text("method") < methods[j].text("method") })
		return mcpResult("Bridge protocol description loaded.", object{"group": value(group), "methods": value(methods)}, false)
	}
	names := []string{}
	for group := range groups {
		names = append(names, group)
	}
	sort.Strings(names)
	counts := []object{}
	for _, group := range names {
		counts = append(counts, object{"group": value(group), "count": value(len(groups[group]))})
	}
	return mcpResult("Bridge protocol description loaded.", object{"groups": value(counts)}, false)
}

const (
	tabPreviewLimit = 30
	maxTabPageSize  = 100
	// Mirrors normalizeTabListParams in the extension.
	maxTabQueryLength = 2048
)

// tabQueryError rejects a query the extension would reject, before discovery
// fans it out. Otherwise each profile fails separately and the merged listing
// reads as a partial page with no matches.
func tabQueryError(params object) string {
	raw := params["query"]
	if raw == nil {
		return ""
	}
	var query string
	schema := object{"type": value("string"), "maxLength": value(maxTabQueryLength)}
	if validateSchema(raw, schema, "tabs.list query") != nil || json.Unmarshal(raw, &query) != nil || strings.TrimFunc(query, jsWhitespace) == "" {
		return fmt.Sprintf("tabs.list query must be a nonblank string of at most %d characters.", maxTabQueryLength)
	}
	return ""
}

// jsWhitespace matches the characters String.prototype.trim removes, so this
// check agrees with the extension on which queries are blank.
func jsWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', '\u2028', '\u2029', '\uFEFF':
		return true
	}
	return unicode.Is(unicode.Zs, r)
}

// tabListSummary describes one tab page. A filtered page counts only matches,
// and its next page is meaningful only with the same query.
func tabListSummary(total, returned, offset, omitted string, truncated, filtered bool) string {
	noun, next := "tab(s)", "Use tabs.list with limit and offset to retrieve another page."
	if filtered {
		noun, next = "matching tab(s)", "Keep the same query and use tabs.list with limit and offset to retrieve another page."
	}
	if !truncated {
		return fmt.Sprintf("Bridge listed %s %s.", total, noun)
	}
	return fmt.Sprintf("Bridge listed %s %s; showing %s at offset %s, %s omitted. %s", total, noun, returned, offset, omitted, next)
}

type tabWindow struct{ offset, limit int }

func requestedTabWindow(params object) tabWindow {
	limit := int(params.number("limit"))
	if limit <= 0 {
		limit = tabPreviewLimit
	}
	return tabWindow{max(0, int(params.number("offset"))), min(limit, maxTabPageSize)}
}

func (w tabWindow) prefix() tabWindow { return tabWindow{limit: w.offset + w.limit} }

func (w tabWindow) pagination(returned, total int) object {
	page := object{
		"totalCount": value(total), "returnedCount": value(returned), "offset": value(w.offset),
		"omittedCount": value(total - returned), "truncated": value(returned < total), "nextOffset": value[*int](nil),
	}
	if next := w.offset + returned; next < total {
		page["nextOffset"] = value(next)
	}
	return page
}

func (w tabWindow) page(tabs []object, total int) object {
	// paginateTabList in the extension uses this same stable working-or-active
	// priority. No tab outside a source's prefix can enter the merged prefix.
	sort.SliceStable(tabs, func(i, j int) bool {
		return (tabs[i].boolean("working") || tabs[i].boolean("active")) && !tabs[j].boolean("working") && !tabs[j].boolean("active")
	})
	start := min(w.offset, len(tabs))
	rows := tabs[start : start+min(w.limit, len(tabs)-start)]
	return object{"tabs": value(rows), "pagination": value(w.pagination(len(rows), total))}
}

func mcpTabPage(tabs []object, params object) object {
	return requestedTabWindow(params).page(tabs, len(tabs))
}

// Keep the number of matches separate from the prefix collected for sorting.
type tabMatches struct {
	rows  []object
	total int
}

func (m *tabMatches) add(response, route object) object {
	result := response.object("result")
	record := mcpClone(route)
	record["ok"] = value(response.boolean("ok") && !result.boolean("partial"))
	if !response.boolean("ok") {
		record["error"], record["tabCount"] = response["error"], value(0)
		return record
	}
	for k, v := range mcpPick(result, "profiles tabCountSource") {
		record[k] = v
	}
	count := result.object("pagination").number("totalCount")
	record["tabCount"] = value(count)
	m.total += int(count)
	var rows []object
	_ = json.Unmarshal(result["tabs"], &rows)
	for _, row := range rows {
		for k, v := range route {
			row[k] = v
		}
	}
	m.rows = append(m.rows, rows...)
	return record
}

// Each request here targets one extension (or the single implicit route).
// Keep earlier chunks private until the entire prefix has succeeded.
func (s *mcpSession) readTabWindow(ctx context.Context, params, args object, era string, window tabWindow) (object, error) {
	request := mcpPick(params, "query")
	var rows []object
	end := window.offset + window.limit
	total := -1
	for {
		offset := window.offset + len(rows)
		limit := min(end-offset, maxTabPageSize)
		request["offset"], request["limit"] = value(offset), value(limit)
		response, err := s.bridge(ctx, "tabs.list", request, args, era)
		if err != nil || !response.boolean("ok") {
			return response, err
		}
		result := response.object("result")
		var chunk []object
		if err := json.Unmarshal(result["tabs"], &chunk); err != nil || chunk == nil {
			return failure(response.text("id"), "INVALID_REQUEST", "tabs.list did not return a tab array."), nil
		}
		page := result.object("pagination")
		if page == nil {
			if response.object("meta").boolean("budget_truncated") {
				return failure(response.text("id"), "RESULT_TOO_LARGE", "Tab listing lost pagination under the token budget."), nil
			}
			// Older extensions ignore paging and return a complete unsorted list.
			legacy := window.page(chunk, len(chunk))
			result["tabs"], result["pagination"] = legacy["tabs"], legacy["pagination"]
			result["tabCountSource"] = value("returnedTabs")
			response["result"] = value(result)
			return response, nil
		}
		count := int(page.number("totalCount"))
		wrongOffset := page["offset"] != nil && page.number("offset") != int64(offset)
		if wrongOffset || page["totalCount"] == nil || count < 0 || len(chunk) > min(limit, max(0, count-offset)) {
			return failure(response.text("id"), "INVALID_REQUEST", "Invalid tabs.list page."), nil
		}
		if total != -1 && count != total {
			return failure(response.text("id"), "RESULT_TRUNCATED", "Tab count changed while reading successive pages."), nil
		}
		total = count
		end = min(end, total)
		if offset < end && len(chunk) == 0 {
			return failure(response.text("id"), "RESULT_TOO_LARGE", "Tab listing returned no rows before the end of the requested page."), nil
		}
		if offset+len(chunk) >= end {
			if len(rows) != 0 {
				rows = append(rows, chunk...)
				result["tabs"], result["pagination"] = value(rows), value(window.pagination(len(rows), total))
				response["result"] = value(result)
			}
			return response, nil
		}
		rows = append(rows, chunk...)
	}
}

func (s *mcpSession) profileTabs(ctx context.Context, params, args object, era string) (object, error) {
	// MCP discovery defaults to the same 30-row preview as its compact output.
	// Raw bbx call tabs.list and explicitly targeted RPCs bypass discovery.
	return s.discoverTabWindow(ctx, params, args, era, requestedTabWindow(params))
}

func (s *mcpSession) discoverTabWindow(ctx context.Context, params, args object, era string, window tabWindow) (object, error) {
	health, err := s.bridge(ctx, "health.ping", object{}, args, era)
	if err != nil || !health.boolean("ok") {
		return health, err
	}
	var connected []object
	_ = json.Unmarshal(health.object("result")["connectedExtensions"], &connected)
	profiles := enabledProfiles(connected)
	if len(profiles) == 0 {
		if len(connected) <= 1 {
			options := mcpClone(args)
			options["_skipProfileDiscovery"] = value(true)
			return s.readTabWindow(ctx, params, options, era, window)
		}
		return failure(health.text("id"), "ACCESS_DENIED", "No connected profile has an enabled window. Select an extensionId from connectedExtensions and request access only for that profile."), nil
	}
	// Merging several profiles needs each one's rows from the start. A single
	// profile already pages in the final order, so ask only for the window.
	source := window
	if len(profiles) > 1 {
		source = window.prefix()
	}
	responses := make([]object, len(profiles))
	jobs := make(chan int, len(profiles))
	for i := range profiles {
		jobs <- i
	}
	close(jobs)
	var workers sync.WaitGroup
	for worker := 0; worker < min(5, len(profiles)); worker++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for i := range jobs {
				if ctx.Err() != nil {
					return
				}
				options := mcpClone(args)
				options["extensionId"] = profiles[i]["extensionId"]
				response, err := s.readTabWindow(ctx, params, options, era, source)
				if err != nil {
					response = failure("", "INTERNAL_ERROR", err.Error())
				}
				responses[i] = response
			}
		}()
	}
	workers.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	matches := tabMatches{rows: []object{}}
	results := make([]object, 0, len(profiles))
	partial := false
	for i, profile := range profiles {
		record := matches.add(responses[i], mcpPick(profile, "extensionId browserName profileLabel"))
		partial = partial || !record.boolean("ok")
		results = append(results, record)
	}
	result := object{"tabs": value(matches.rows), "pagination": value(window.pagination(len(matches.rows), matches.total))}
	if len(profiles) > 1 {
		result = window.page(matches.rows, matches.total)
	}
	if params["query"] != nil {
		result["filtered"] = value(true)
	}
	result["profiles"], result["connectedExtensions"], result["partial"] = value(results), value(connected), value(partial)
	return success(health.text("id"), result), nil
}

func (s *mcpSession) destinations() ([]object, error) {
	remotes, err := readRemoteConfig(s.config)
	if err != nil {
		return nil, err
	}
	destinations := []object{{"id": value("local"), "local": value(true), "host": value[*string](nil), "port": value[*int](nil)}}
	for _, remote := range remotes.Remotes {
		destinations = append(destinations, object{"id": value(remote.ID), "local": value(false), "host": value(remote.Host), "port": value(remote.Port)})
	}
	return destinations, nil
}

func (s *mcpSession) status(ctx context.Context, args object, era string) (object, error) {
	if mcpHasTarget(args) {
		response, err := s.bridge(ctx, "health.ping", object{}, args, era)
		if err != nil {
			return nil, err
		}
		return mcpResponse(response, "health.ping", object{}), nil
	}
	destinations, err := s.destinations()
	if err != nil {
		return nil, err
	}
	requested := args.text("destinationId")
	if requested != "" {
		selected := []object{}
		for _, destination := range destinations {
			if destination.text("id") == requested {
				selected = append(selected, destination)
			}
		}
		if len(selected) == 0 {
			selected = append(selected, object{"id": value(requested), "local": value(false)})
		}
		destinations = selected
	}
	results := []object{}
	issues := []string{}
	report := object{}
	for _, destination := range destinations {
		if destination.boolean("local") {
			report, err = s.doctor(ctx)
			if err != nil {
				return nil, err
			}
			_ = json.Unmarshal(report["issues"], &issues)
			result := mcpClone(destination)
			result["reachable"] = report["daemonReachable"]
			for _, key := range strings.Fields("extensionConnected accessEnabled routeReady routeTabId") {
				result[key] = report[key]
			}
			if report.boolean("extensionUnresponsive") {
				result["extensionUnresponsive"] = value(true)
			}
			if report["accessSettings"] != nil {
				result["accessSettings"] = report["accessSettings"]
			}
			results = append(results, result)
			continue
		}
		options := mcpClone(args)
		options["destinationId"] = destination["id"]
		response, err := s.bridge(ctx, "health.ping", object{}, options, era)
		if err != nil {
			response = failure("", "INTERNAL_ERROR", err.Error())
		}
		health := response.object("result")
		access := health.object("access")
		reachable := response.boolean("ok") && health.text("daemon") == "ok"
		ready := reachable && access.boolean("routeReady")
		result := mcpClone(destination)
		result["reachable"], result["daemonReachable"], result["extensionConnected"], result["accessEnabled"], result["routeReady"] = value(reachable), value(reachable), value(health.boolean("extensionConnected")), value(access.boolean("enabled")), value(ready)
		result["routeTabId"] = value[*int](nil)
		if access["routeTabId"] != nil {
			result["routeTabId"] = access["routeTabId"]
		}
		if access["reason"] != nil {
			result["routeReason"] = access["reason"]
		}
		if reachable && health.text("extension") == "unresponsive" {
			result["extensionUnresponsive"] = value(true)
		}
		result["health"] = value(mcpResponse(response, "health.ping", object{}).object("structuredContent"))
		results = append(results, result)
	}
	if requested != "" && requested != "local" {
		result := results[0]
		out := mcpClone(result)
		out["ok"], out["destination"] = result["routeReady"], value(destinations[0])
		// The routed tab being a restricted page, such as about:blank, does not
		// stop the agent from opening or selecting a web tab. Only an
		// unreachable daemon, a missing extension, or disabled access does.
		usable := result.boolean("reachable") && result.boolean("extensionConnected") && result.boolean("accessEnabled")
		return mcpResult(destinationStatusSummary(requested, result), out, !usable), nil
	}
	report["issues"] = value(issues)
	summary := "Browser Bridge is ready."
	if len(issues) > 0 {
		summary = fmt.Sprintf("Browser Bridge has %d readiness issue(s).", len(issues))
	}
	if report.boolean("healthAvailable") && report.object("connections").number("extensionCount") > 1 {
		summary += " Multiple local profiles are connected. " + doctorProfileHint(report.boolean("extensionUnresponsive"), report.boolean("accessEnabled"),
			"Use browser_call method tabs.list to select the intended extensionId and tabId.")
	}
	return mcpResult(summary, object{"ok": value(len(issues) == 0), "evidence": value(report), "destinations": value(results)}, false), nil
}

func (s *mcpSession) destinationTabs(ctx context.Context, args object, era string) (object, error) {
	destinations, err := s.destinations()
	if err != nil {
		return nil, err
	}
	if len(destinations) == 1 {
		options := mcpClone(args)
		options["destinationId"] = value("local")
		return s.handleTool(ctx, "browser_tabs", options, era)
	}
	params := mcpPick(args, "query limit offset")
	if err := validateMethodParams("tabs.list", params); err != nil {
		return mcpErrorResult("INVALID_REQUEST", err.Error()), nil
	}
	if message := tabQueryError(params); message != "" {
		return mcpErrorResult("INVALID_REQUEST", message), nil
	}
	window := requestedTabWindow(params)
	// Each remote can take a full dial timeout when it is down; ask them all
	// at once and assemble the answers in destination order.
	responses := make([]object, len(destinations))
	var workers sync.WaitGroup
	for i, destination := range destinations {
		workers.Go(func() {
			options := mcpClone(args)
			options["destinationId"] = destination["id"]
			// Discover each profile once, even if the destination prefix needs
			// several wire pages. A later profile error invalidates all its rows.
			response, err := s.discoverTabWindow(ctx, params, options, era, window.prefix())
			if err != nil {
				response = failure("", "INTERNAL_ERROR", err.Error())
			}
			responses[i] = response
		})
	}
	workers.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	matches := tabMatches{rows: []object{}}
	results := make([]object, 0, len(destinations))
	failures := 0
	for i, destination := range destinations {
		record := matches.add(responses[i], object{"destinationId": destination["id"]})
		if !record.boolean("ok") {
			failures++
		}
		results = append(results, record)
	}
	out := window.page(matches.rows, matches.total)
	if args["query"] != nil {
		out["filtered"] = value(true)
	}
	out["ok"], out["destinations"] = value(failures == 0), value(results)
	if failures != 0 {
		out["partial"] = value(true)
	}
	noun, next := "tab(s)", "Follow pagination.nextOffset until null to retrieve remaining tabs."
	if args["query"] != nil {
		noun, next = "matching tab(s)", "Keep the same query and follow pagination.nextOffset until null to retrieve remaining matches."
	}
	summary := fmt.Sprintf("Listed %d %s across %d destination(s), %d destination error(s).", matches.total, noun, len(destinations), failures)
	if page := out.object("pagination"); page.boolean("truncated") {
		summary += fmt.Sprintf(" Showing %d at offset %d, %d omitted. %s", page.number("returnedCount"), page.number("offset"), page.number("omittedCount"), next)
	}
	return mcpResult(summary, out, failures == len(destinations) && matches.total == 0), nil
}

// destinationStatusSummary states each readiness fact, so a client that shows
// only the text still learns what to do next.
func destinationStatusSummary(id string, result object) string {
	switch {
	case !result.boolean("reachable"):
		return fmt.Sprintf("Destination %q is not reachable. Check the tunnel or proxy, then retry.", id)
	case !result.boolean("extensionConnected"):
		return fmt.Sprintf("Destination %q daemon is reachable, but no browser extension is connected.", id)
	case result.boolean("extensionUnresponsive"):
		return fmt.Sprintf("Destination %q extension is connected but not responding. Ask the user to reload the Browser Bridge extension in that browser profile; browser calls will time out until then.", id)
	case !result.boolean("accessEnabled"):
		return fmt.Sprintf("Destination %q extension is connected, but window access is disabled. Call access.request, then ask the user to click Enable.", id)
	case !result.boolean("routeReady"):
		reason := result.text("routeReason")
		if reason == "" {
			reason = "not ready"
		}
		return fmt.Sprintf("Destination %q is connected with access enabled. The routed tab is %s; create a tab or pass a web tabId.", id, strings.ReplaceAll(reason, "_", " "))
	}
	return fmt.Sprintf("Destination %q is connected, access is enabled, and the routed tab is ready.", id)
}
