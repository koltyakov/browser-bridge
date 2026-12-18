package tokenizer

import (
	"strings"
	"testing"
)

func TestCount(t *testing.T) {
	// Reference counts from o200k_base, including compact browser results.
	for text, want := range map[string]int{
		"": 0, "hello world": 2, "こんにちは": 1, "お誕生日おめでとう": 8,
		`{"x":1,"y":2,"width":3,"height":4}`:       17,
		`{"nodes":[{"tag":"div"},{"tag":"span"}]}`: 13,
		`{"value":"こんにちは"}`:                        5,
		`{"text":"The account settings page lets you change your password and update your email address."}`: 19,
		strings.Repeat("x", 8192): 1024,
		"  hello world":           3,
		"hello, I'm here!":        5,
		"😀":                       1,
		"\n \n":                   1,
		"<|endoftext|>":           7,
		"\xff":                    1,
		strings.Repeat("你", 1024): 1024,
	} {
		if got := Count(text); got != want {
			t.Errorf("Count(%.100q) = %d, want %d", text, got, want)
		}
	}
	if len(loadRanks()) != 199998 {
		t.Fatal("incomplete o200k_base vocabulary")
	}
}

func TestBoundedPieces(t *testing.T) {
	for _, text := range []string{strings.Repeat("ภาษาไทย", 1024), strings.Repeat("\x80", 1024), strings.Repeat("雪", 1024)} {
		if got := Count(text); got < 1 || got > len(text) {
			t.Fatalf("invalid token count for long piece: %d", got)
		}
	}
}

func BenchmarkLongPieces(b *testing.B) {
	for name, input := range map[string]string{"same": strings.Repeat("a", 1<<20), "encoded": strings.Repeat("aGVsbG8+", 1<<17)} {
		b.Run(name, func(b *testing.B) {
			b.SetBytes(int64(len(input)))
			for b.Loop() {
				Count(input)
			}
		})
	}
}
