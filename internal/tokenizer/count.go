// Package tokenizer estimates ordinary text tokens using the o200k_base
// vocabulary. No network, provider credentials or input caches are involved.
package tokenizer

import (
	"compress/gzip"
	_ "embed"
	"io"
	"regexp"
	"strings"
	"sync"
	"unicode/utf8"
)

//go:embed o200k_base.gz
var vocabulary string

// Keep the vocabulary out of the startup path of the daemon, native relay
// and non-browser commands. Map keys share the decompressed string.
var loadRanks = sync.OnceValue(func() map[string]int {
	reader, err := gzip.NewReader(strings.NewReader(vocabulary))
	if err != nil {
		panic(err)
	}
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(reader)
	if err != nil {
		panic(err)
	}
	ranks := make(map[string]int, 199998)
	for rest := string(data); len(rest) != 0; {
		next := 1 + int(rest[0])
		ranks[rest[1:next]] = len(ranks)
		rest = rest[next:]
	}
	return ranks
})

// OpenAI tiktoken's o200k_base pattern, adapted for Go's RE2. The whitespace
// lookahead is handled below. Special-token spellings in page text are literal.
const (
	upper = `[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}]`
	lower = `[\p{Ll}\p{Lm}\p{Lo}\p{M}]`
	space = `\s\v\p{Z}\x{85}`
)

var piece = regexp.MustCompile(`^(?:[^\r\n\pL\pN]?(?:` + upper + `*` + lower + `+|` + upper + `+` + lower + `*)(?i:'s|'t|'re|'ve|'m|'ll|'d)?|\pN{1,3}| ?[^` + space + `\pL\pN]+[\r\n/]*|[` + space + `]*[\r\n]+|([` + space + `]+))`)

// Count returns a model-specific estimate. Bound work for unbroken strings
// such as minified data by splitting long pieces at rune boundaries.
func Count(text string) int {
	ranks := loadRanks()
	count := 0
	for len(text) > 0 {
		match := piece.FindStringSubmatchIndex(text)
		end := match[1]
		if match[2] >= 0 && end < len(text) {
			// Reserve the last space for the next word when possible.
			if _, size := utf8.DecodeLastRuneInString(text[:end]); end > size {
				end -= size
			}
		}
		for end > 0 {
			n := min(end, 512)
			for n < end && n > 0 && !utf8.RuneStart(text[n]) {
				n--
			}
			if n == 0 { // Invalid UTF-8 with a long run of continuation bytes.
				n = 512
			}
			count += pieceCount(text[:n], ranks)
			text, end = text[n:], end-n
		}
	}
	return count
}

// Byte pair encoding: merge the leftmost lowest-ranked adjacent pair,
// updating only the two neighboring ranks. We never need to emit token IDs.
func pieceCount(s string, ranks map[string]int) int {
	if _, ok := ranks[s]; ok {
		return 1
	}
	const missing = 1 << 30
	var offsets, pairs [513]int
	n := len(s)
	for i := 0; i <= n; i++ {
		offsets[i] = i
	}
	update := func(i int) {
		rank, ok := ranks[s[offsets[i]:offsets[i+2]]]
		if !ok {
			rank = missing
		}
		pairs[i] = rank
	}
	for i := 0; i < n-1; i++ {
		update(i)
	}
	for n > 1 {
		best := 0
		for i := 1; i < n-1; i++ {
			if pairs[i] < pairs[best] {
				best = i
			}
		}
		if pairs[best] == missing {
			break
		}
		copy(offsets[best+1:n], offsets[best+2:n+1])
		copy(pairs[best:n-2], pairs[best+1:n-1])
		n--
		if best > 0 {
			update(best - 1)
		}
		if best < n-1 {
			update(best)
		}
	}
	return n
}
