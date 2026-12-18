# Repository task runner. npm lifecycle hooks stay independent of Make so the
# published bootstrap package can install on machines without development tools.
.DEFAULT_GOAL := help
.DELETE_ON_ERROR:
.SILENT:

# Tests and packaging share dist/. Preserve prerequisite
# order even with make -j, especially tests -> native builds -> npm packaging.
.NOTPARALLEL:

NODE ?= node
NPM ?= npm
GO ?= go
# Go's race detector does not support Windows ARM64.
GO_TEST_RACE = $(if $(filter windows-arm64,$(shell $(GO) env GOOS)-$(shell $(GO) env GOARCH)),,-race)
GO_COVER_PROFILE = dist/coverage/go-unit.out
GOLANGCI_LINT_VERSION ?= v2.14.0
INSTALL_DIR ?=
TARGET ?=
TARBALL ?= ./browserbridge-bbx-$(shell "$(NODE)" -p "require('./package.json').version").tgz
ARGS ?=
TEST_ARGS ?=
TEST_FILES ?= packages/*/test/*.test.ts protocol/test/*.test.ts tests/integration/*.test.ts tests/fixtures/*/*.test.ts tests/native/*.test.ts
EXEC = $(NPM) exec --no --
DEVELOPMENT_LDFLAGS = -X github.com/koltyakov/browser-bridge/internal/bridge.developmentHash=$(shell "$(NODE)" scripts/native-build-hash.mjs)
# npm exec sets npm_command=exec, which changes the installer behavior exercised
# by subprocess tests. Invoke c8 directly to preserve the caller's environment.
C8 = "$(NODE)" node_modules/c8/bin/c8.js
ifeq ($(OS),Windows_NT)
EXE = .exe
endif

.PHONY: help tidy deps deps-update clean build build-extension build-native lint lint-js lint-go typecheck format format-js \
	format-go check-go-format format-check test test-js test-runtime test-go test-native \
	vet-go coverage coverage-review coverage-check coverage-go coverage-go-check generate-protocol check-protocol \
	generate-readability check-readability generate-tokenizer \
	check-release-version check check-extension-zip package-extension package-native \
	package-native-all check-macos-signing sign-macos submit-macos package-npm pack pack-dry-run release-check prepublish-check \
	publish-native publish-release publish-npm fixture-browser fixture-interaction bench-interaction bench-comparative bench-perform-choices bench-iframe-wait bench-snapshots \
	run status daemon install-manifest install sync-version bench-runtime bench-npm-launch test-visual-live test-inspection-live test-mcp-live test-workflows-live test-chaos-live test-arc-live test-input-live test-full-chain-live test-sourcemaps-live

help: ## Show available tasks; the default when running make
	@"$(NODE)" -e "const fs = require('node:fs'); for (const m of fs.readFileSync('Makefile', 'utf8').matchAll(/^([a-z][a-z-]+):.*?## (.+)$$/gm)) console.log(m[1].padEnd(24) + m[2]);"

tidy: ## Tidy Go module dependencies
	$(GO) mod tidy

deps: sync-version ## Install locked npm dependencies and download and tidy Go modules
	$(GO) mod download
	$(GO) mod tidy
	$(NPM) ci

deps-update: ## Update Go dependencies, including test dependencies, and tidy modules
	$(GO) get -u -t ./...
	$(GO) mod tidy

clean: ## Remove build output, coverage, and generated npm hashes
	"$(NODE)" -e "const fs = require('node:fs'); for (const file of ['dist', 'coverage', 'bbx', 'bbx.exe', 'packages/npm/native-manifest.json']) fs.rmSync(file, {recursive: true, force: true});"

build: build-extension build-native ## Build the unpacked extension and local Go executable

build-extension: sync-version ## Compile the unpacked extension with source maps
	"$(NODE)" scripts/package-extension.mjs --build-only

build-native: export CGO_ENABLED = 0
build-native: generate-protocol ## Build the local Go executable with current version metadata
	$(GO) build -trimpath -tags=nethttpomithttp2,purego -gcflags=all=-l -ldflags="-s -w -funcalign=8 $(DEVELOPMENT_LDFLAGS)" -o dist/cli/bbx$(EXE) ./cmd/bbx

install: generate-protocol build ## Build and install to ~/.local/bin, refresh native registration, and restart runtime
	./dist/cli/bbx$(EXE) install-self $(if $(INSTALL_DIR),--bin-dir "$(INSTALL_DIR)",) $(ARGS)

lint: lint-js lint-go ## Check JavaScript/TypeScript and Go lint and formatting

lint-js: ## Check JavaScript/TypeScript lint and formatting
	$(EXEC) oxlint .
	$(EXEC) oxfmt --check .

lint-go: check-go-format ## Check Go formatting and run pinned golangci-lint
	$(GO) run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION) run --timeout=5m

typecheck: ## Check TypeScript and typed JavaScript
	$(EXEC) tsc --noEmit

format: format-js format-go ## Format JavaScript, TypeScript, and Go

format-js: ## Format JavaScript, TypeScript, and project configuration
	$(EXEC) oxfmt .

format-go: ## Format Go source
	gofmt -w cmd internal tests

check-go-format: ## Check Go formatting without changing files
	"$(NODE)" scripts/check-go-format.mjs

format-check: check-go-format ## Check all source formatting
	$(EXEC) oxfmt --check .

test: test-go test-js ## Run Go tests (race detector where supported) and Node tests with coverage

test-js: build-extension build-native ## Run Node tests with coverage; override TEST_FILES or TEST_ARGS
	$(C8) "$(NODE)" --import tsx --test $(TEST_ARGS) $(TEST_FILES)

test-runtime: build-extension build-native ## Run the Node suite without coverage
	"$(NODE)" --import tsx --test $(TEST_ARGS) $(TEST_FILES)

test-visual-live: build-extension build-native ## Verify visual baselines and opt-in overhead in real Chrome; requires enabled access
	"$(NODE)" --import tsx --test tests/live/visual-baselines.test.ts

test-inspection-live: build-extension build-native ## Read-only CLI/MCP matrix; set BBX_LIVE_EXTENSION_ID and BBX_LIVE_TAB_ID
	"$(NODE)" --import tsx --test --test-concurrency=1 tests/live/inspection.test.ts tests/live/inspection-fuzz.test.ts

test-mcp-live: build-native ## Read-only conversation routing; set BBX_LIVE_EXTENSION_ID, BBX_LIVE_TAB_ID, BBX_LIVE_SECOND_TAB_ID
	"$(NODE)" --import tsx --test tests/live/mcp-conversations.test.ts

test-workflows-live: build-extension build-native ## Public demo forms and multi-tab mutations; set BBX_LIVE_PROFILE_LABEL or BBX_LIVE_EXTENSION_ID
	"$(NODE)" --import tsx --test --test-concurrency=1 tests/live/workflows.test.ts

test-sourcemaps-live: build-extension build-native ## Resolve a fixture bundle's error through its source map in real Chrome; set BBX_LIVE_EXTENSION_ID
	"$(NODE)" --import tsx --test tests/live/source-maps.test.ts

test-input-live: build-extension ## Disposable headless native-input/observer faults and genuine legacy responses; set BBX_INPUT_CHROME
	"$(NODE)" --import tsx --test tests/live/input-aftermath.test.ts

test-full-chain-live: build-extension build-native ## Isolated MCP/native/Chrome restart, cancel, reconnect and real mixed-version regressions
	"$(NODE)" --import tsx --test tests/live/full-chain.test.ts

test-chaos-live: build-extension build-native ## Disposable Linux headed-Chrome recovery/leak tests; set BBX_CHAOS_CHROME
	"$(NODE)" --import tsx --test --test-concurrency=1 tests/live/chaos.test.ts

test-arc-live: build-extension build-native ## Isolated macOS Arc endpoint/native/bridge stages; set BBX_ARC_BROWSER
	$(GO) run ./tests/live/arc-runner $(ARGS)

test-go: ## Run Go tests with coverage and the race detector where supported
	"$(NODE)" -e "require('node:fs').mkdirSync('dist/coverage', {recursive: true})"
	$(GO) test $(GO_TEST_RACE) -coverprofile=$(GO_COVER_PROFILE) ./...

coverage-go: ## Report Go unit-test statement coverage from the last test-go run
	$(GO) tool cover -func=$(GO_COVER_PROFILE)

coverage-go-check: ## Enforce separate Go runtime and protocol unit-coverage baselines
	"$(NODE)" scripts/check-go-coverage.mjs $(GO_COVER_PROFILE)

test-native: test-go build-native ## Run Go tests and native cross-language integration tests
	"$(NODE)" --import tsx --test $(TEST_ARGS) tests/native/*.test.ts tests/integration/*.test.ts

vet-go: ## Run Go static analysis
	$(GO) vet ./...

coverage: ## Report coverage from the last test-js run
	$(C8) report --reporter=text --reporter=text-summary

coverage-review: ## List the lowest-covered files
	$(C8) report --reporter=json-summary
	"$(NODE)" scripts/review-coverage.mjs

# .c8rc.json excludes third-party sources reached through bundled source maps.
# c8 check-coverage ignores that option, so check through report instead.
coverage-check: ## Enforce the existing line and branch coverage thresholds
	$(C8) report --check-coverage --reporter=text-summary --lines 92 --branches 83

sync-version: ## Mirror manifest.json locally or the pipeline Git tag into package metadata
	"$(NODE)" scripts/version.mjs --sync

generate-protocol: sync-version ## Generate shared protocol types, schemas, catalog, and skills
	"$(NODE)" --import tsx scripts/generate-protocol.mjs

check-protocol: ## Check that generated protocol files are current
	"$(NODE)" --import tsx scripts/generate-protocol.mjs --check

generate-readability: ## Reproduce the audited document-only Readability subset
	"$(NODE)" scripts/vendor-readability.mjs

generate-tokenizer: ## Rebuild the offline tokenizer vocabulary from the pinned upstream data
	"$(NODE)" scripts/vendor-tokenizer.mjs

check-readability: ## Verify the pinned Readability sources and transformations
	"$(NODE)" scripts/vendor-readability.mjs --check

check-release-version: ## Check release version consistency
	"$(NODE)" scripts/check-release-version.mjs

check: sync-version check-release-version check-protocol check-readability lint typecheck vet-go test coverage-check coverage-go-check ## Run all source validation and tests

package-extension: sync-version ## Build the release extension directory and ZIP without source maps
	"$(NODE)" scripts/package-extension.mjs

check-extension-zip: ## Validate the existing extension ZIP
	"$(NODE)" scripts/check-extension-zip.mjs

package-native: generate-protocol ## Build a size-checked native release binary; optional TARGET=linux-amd64
	"$(NODE)" scripts/build-native.mjs $(TARGET)

package-native-all: generate-protocol ## Build all six size-checked native release targets
	"$(NODE)" scripts/build-native.mjs --all

check-macos-signing: ## Sign disposable copies and authenticate to Apple without submitting binaries
	bash scripts/sign-macos.sh check

sign-macos: ## Sign and notarize both existing Darwin binaries before native publication
	bash scripts/sign-macos.sh notarize

submit-macos: ## CI only: sign and submit without waiting for Apple's decision
	bash scripts/sign-macos.sh submit

pack: ## Pack the npm launcher independently of native builds
	$(NPM) pack

pack-dry-run: ## Validate npm launcher contents without native builds
	$(NPM) pack --dry-run

package-npm: pack ## Create the npm launcher tarball without native builds

release-check: check package-extension check-extension-zip package-native-all pack-dry-run ## Validate and build release artifacts without publishing

prepublish-check: check ## Validate source before npm publication

publish-native: ## Publish and verify existing immutable native assets on GitHub
	"$(NODE)" scripts/publish-native.mjs

publish-release: ## Publish and verify existing native assets and extension ZIP on GitHub
	"$(NODE)" scripts/publish-native.mjs --include-extension

publish-npm: ## Publish the current-version tarball; optional TARBALL or ARGS
	$(NPM) publish "$(TARBALL)" --access public $(ARGS)

fixture-browser: ## Start the browser reliability fixture; optional ARGS='--port 4317'
	"$(NODE)" tests/fixtures/browser-reliability/server.mjs $(ARGS)

fixture-interaction: ## Start the agent interaction fixture
	"$(NODE)" tests/fixtures/agent-interaction/server.mjs $(ARGS)

bench-interaction: build-native ## Run the interaction benchmark
	"$(NODE)" tests/fixtures/agent-interaction/bench.mjs $(ARGS)

bench-comparative: build-extension build-native ## Isolated paired task benchmarks; set BBX_BENCH_CHROME, optional ARGS='--runs=30 --headed'
	"$(NODE)" --import tsx tests/fixtures/comparative-benchmark/cli.ts $(ARGS)

bench-perform-choices: build-extension build-native ## Compare intermediate reads and choices against split MCP calls in disposable Chrome; set BBX_BENCH_CHROME
	"$(NODE)" --import tsx --test tests/live/perform-choices.test.ts

bench-iframe-wait: build-extension build-native ## Measure total and ready-to-match delay; set BBX_BENCH_CHROME, optional ARGS='--runs=30 --target-ms=500'
	"$(NODE)" --import tsx tests/fixtures/iframe-wait/bench.ts $(ARGS)

bench-snapshots: build-extension build-native ## Measure first-snapshot readiness and multi-agent throughput in disposable Chrome
	"$(NODE)" --import tsx tests/fixtures/snapshot-benchmark.ts $(ARGS)

bench-runtime: ## Benchmark daemon routing while storage is blocked; optional ARGS='-benchtime=2s'
	$(GO) test -run '^$$' -bench BenchmarkDaemonHealthWhileStorageBlocked -benchmem $(ARGS) ./internal/bridge

bench-npm-launch: export BBX_BENCH_NPM = 1
bench-npm-launch: build-native ## Compare direct Go, Node wrapper, and installed npm command startup
	"$(NODE)" --import tsx --test tests/native/npm-wrapper.test.ts

run: generate-protocol ## Run the workspace Go CLI; e.g. make run ARGS='call health.ping'
	$(GO) run -ldflags="$(DEVELOPMENT_LDFLAGS)" ./cmd/bbx $(ARGS)

status: generate-protocol ## Check bridge status using the workspace Go CLI
	$(GO) run -ldflags="$(DEVELOPMENT_LDFLAGS)" ./cmd/bbx status

daemon: generate-protocol ## Start the daemon using the workspace Go CLI
	$(GO) run -ldflags="$(DEVELOPMENT_LDFLAGS)" ./cmd/bbx --bridge-daemon

install-manifest: build-native ## Register the built workspace native host; optional ARGS='<extension-id>'
	./dist/cli/bbx$(EXE) install $(ARGS)
