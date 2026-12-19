package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

var installExtensionPattern = regexp.MustCompile(`^[a-z]{32}$`)

func installContains(values []string, value string) bool {
	for _, candidate := range values {
		if candidate == value {
			return true
		}
	}
	return false
}

func installExists(path string) bool { _, err := os.Stat(path); return err == nil }

func installDefaultBrowser() string {
	return installDefaultBrowserForPlatform(runtime.GOOS)
}

func installDefaultBrowserForPlatform(platform string) string {
	if platform == "linux" {
		return "chromium"
	}
	return "chrome"
}

func installUserHome() (string, error) { return os.UserHomeDir() }

// Platform and environment arguments keep path rules testable without touching
// a browser profile on the machine running the tests.
func installManifestDir(platform, home, browser string, env func(string) string) string {
	definition := installBrowserByKey(browser)
	if definition == nil {
		return ""
	}
	if platform == "darwin" && definition.macNativeMessagingDir != "" {
		return filepath.Join(home, "Library", "Application Support", filepath.FromSlash(definition.macNativeMessagingDir), "NativeMessagingHosts")
	}
	if platform == "linux" && definition.linuxNativeMessagingDir != "" {
		base := env("CHROME_CONFIG_HOME")
		if base == "" {
			base = xdgDirectory(env, "XDG_CONFIG_HOME", filepath.Join(home, ".config"))
		}
		return filepath.Join(base, filepath.FromSlash(definition.linuxNativeMessagingDir), "NativeMessagingHosts")
	}
	if platform == "windows" {
		bridgeHome := env("BROWSER_BRIDGE_HOME")
		if bridgeHome == "" {
			local := env("LOCALAPPDATA")
			if local == "" {
				local = filepath.Join(home, "AppData", "Local")
			}
			bridgeHome = filepath.Join(local, "Browser Bridge")
		}
		return filepath.Join(bridgeHome, filepath.FromSlash(definition.windowsManifestDir))
	}
	return installLegacyManifestDir(platform, home, browser, env)
}

// The browser-owned directories remain valid discovery targets on Unix and
// are retained for existing Windows installations instead of forcing a move.
func installLegacyManifestDir(platform, home, browser string, env func(string) string) string {
	if snap := installSnapProfileDir(platform, home, browser, env); snap != "" && installExists(snap) {
		return filepath.Join(snap, "NativeMessagingHosts")
	}
	root := installBrowserProfileDir(platform, home, browser, env)
	if root == "" {
		return ""
	}
	return filepath.Join(root, "NativeMessagingHosts")
}

// Profile locations are independent of fixed native-host lookup directories.
func installBrowserProfileDir(platform, home, browser string, env func(string) string) string {
	definition := installBrowserByKey(browser)
	if definition == nil {
		return ""
	}
	var base, sub string
	switch platform {
	case "darwin":
		base = filepath.Join(home, "Library", "Application Support")
		sub = definition.macDir
	case "windows":
		base = env("LOCALAPPDATA")
		fallback := "Local"
		if definition.windowsRoaming {
			base, fallback = env("APPDATA"), "Roaming"
		}
		if base == "" {
			base = filepath.Join(home, "AppData", fallback)
		}
		sub = definition.windowsDir
	default:
		base = env("CHROME_CONFIG_HOME")
		if base == "" {
			base = xdgDirectory(env, "XDG_CONFIG_HOME", filepath.Join(home, ".config"))
		}
		sub = definition.linuxDir
	}
	return filepath.Join(base, filepath.FromSlash(sub))
}

func installSnapProfileDir(platform, home, browser string, env func(string) string) string {
	definition := installBrowserByKey(browser)
	if platform != "linux" || definition == nil || definition.linuxSnapDir == "" ||
		env("CHROME_CONFIG_HOME") != "" || filepath.IsAbs(env("XDG_CONFIG_HOME")) {
		return ""
	}
	return filepath.Join(home, filepath.FromSlash(definition.linuxSnapDir))
}

func installRegistryKey(browser string) string {
	definition := installBrowserByKey(browser)
	if definition == nil {
		return ""
	}
	return `HKCU\Software\` + definition.registry + `\NativeMessagingHosts\` + hostName
}

func installRegistry(ctx context.Context, args ...string) error {
	program := "reg.exe"
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = os.Getenv("WINDIR")
	}
	if root != "" {
		program = filepath.Join(root, "System32", "reg.exe")
	}
	output, err := exec.CommandContext(ctx, program, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("registry: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

func installParseExtensionID(input string) (string, error) {
	id := input
	if strings.HasPrefix(id, "chrome-extension://") {
		id = strings.TrimSuffix(strings.TrimPrefix(id, "chrome-extension://"), "/")
	}
	if !installExtensionPattern.MatchString(id) {
		return "", fmt.Errorf("invalid extension ID %q: expected 32 lowercase letters or chrome-extension://<id>/", input)
	}
	return id, nil
}

// Resolve the destination rather than replacing a symlink to a user's config.
// This also supports dangling links used by dotfile managers.
func installResolveFile(path string) (string, error) {
	for depth := 0; depth < 40; depth++ {
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			return path, nil
		}
		if err != nil {
			return "", err
		}
		if info.Mode()&os.ModeSymlink == 0 {
			return path, nil
		}
		target, err := os.Readlink(path)
		if err != nil {
			return "", err
		}
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(path), target)
		}
		path = target
	}
	return "", fmt.Errorf("too many symlinks resolving %s", path)
}

func installAtomicWrite(path string, data []byte, mode os.FileMode) error {
	resolved, err := installResolveFile(path)
	if err != nil {
		return err
	}
	if info, statErr := os.Stat(resolved); statErr == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("refusing to replace non-file %s", path)
		}
		mode = info.Mode().Perm()
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return statErr
	}
	if err := os.MkdirAll(filepath.Dir(resolved), 0755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(resolved), ".browser-bridge-*")
	if err != nil {
		return err
	}
	temporary := f.Name()
	defer func() { _ = os.Remove(temporary) }()
	if err = f.Chmod(mode); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(temporary, resolved)
}

func installShellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'" }

// Resolve the running Go executable, never a PATH command that could select an
// npm shim. Both MCP clients and browser-launched native hosts use this path.
func installExecutablePath() (string, error) {
	executable, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(executable)
}

func installLauncher(c config, executable string) (string, []byte) {
	return installLauncherForPlatform(c, executable, runtime.GOOS)
}

func installLauncherForPlatform(c config, executable, platform string) (string, []byte) {
	if platform == "windows" {
		// Percent signs expand even inside cmd.exe double quotes.
		escape := func(s string) string { return strings.ReplaceAll(s, "%", "%%") }
		body := "@echo off\r\nsetlocal DisableDelayedExpansion\r\n"
		// An explicit bridge home selects an isolated named pipe on Windows.
		// Do not turn the default TCP installation into that mode implicitly.
		if os.Getenv("BROWSER_BRIDGE_HOME") != "" {
			body += "set \"BROWSER_BRIDGE_HOME=" + escape(c.home) + "\"\r\n"
		}
		for _, key := range []string{"BBX_TCP_PORT", "BBX_TCP_HOST", "BBX_TCP_BIND_HOST", "BBX_NPM_VERSION"} {
			if v := os.Getenv(key); v != "" {
				body += "set \"" + key + "=" + escape(v) + "\"\r\n"
			}
		}
		body += "\"" + escape(executable) + "\" --native-host %*\r\n"
		return filepath.Join(c.home, "native-host-launcher.cmd"), []byte(body)
	}
	body := "#!/bin/sh\nexport BROWSER_BRIDGE_HOME=" + installShellQuote(c.home) + "\n"
	for _, key := range []string{"BBX_TCP_PORT", "BBX_TCP_HOST", "BBX_TCP_BIND_HOST", "BBX_NPM_VERSION"} {
		if v := os.Getenv(key); v != "" {
			body += "export " + key + "=" + installShellQuote(v) + "\n"
		}
	}
	body += "exec " + installShellQuote(executable) + " --native-host \"$@\"\n"
	return filepath.Join(c.home, "native-host-launcher.sh"), []byte(body)
}

func installNativeRegistration(ctx context.Context, c config, browser, extensionID string, preserveOrigins bool) (object, error) {
	system, err := nativeRegistrationHostSystem()
	if err != nil {
		return nil, err
	}
	return installNativeRegistrationWithSystem(ctx, c, browser, extensionID, preserveOrigins, system)
}

func installNativeRegistrationWithSystem(ctx context.Context, c config, browser, extensionID string, preserveOrigins bool, system nativeRegistrationSystem) (object, error) {
	return installNativeRegistrations(ctx, c, browser, extensionID, preserveOrigins, system, false)
}

func installRequestedExtensionIDs(extensionID string, system nativeRegistrationSystem) ([]string, bool, error) {
	if extensionID == "" {
		if fromEnv, exists := system.lookup("BROWSER_BRIDGE_EXTENSION_ID"); exists {
			extensionID = fromEnv
		} else if len(system.storeIDs) > 0 {
			return system.storeIDs, false, nil
		} else {
			return publishedExtensionIDs, false, nil
		}
	}
	id, err := installParseExtensionID(extensionID)
	return []string{id}, true, err
}

type nativeRegistrationPlan struct {
	result object
	file   nativeRegistrationFile
}

type nativeOriginPolicy struct {
	ids      []string
	explicit bool
	preserve bool
	profiles []string
}

// New hosts and upgrades of store-only hosts accept every published ID.
// Custom allowlists gain only IDs detected in this manifest's own profiles.
func (p nativeOriginPolicy) merge(ctx context.Context, existing, migrated []string) ([]string, string) {
	if p.explicit && !p.preserve {
		existing = nil
	}
	storeOnly := true
	primary := ""
	var origins []string
	for _, origin := range existing {
		if installContains(origins, origin) {
			continue
		}
		origins = append(origins, origin)
		id, err := installParseExtensionID(origin)
		if err != nil || !installContains(p.ids, id) {
			storeOnly = false
		}
		if err == nil && primary == "" {
			primary = id
		}
	}
	if primary == "" {
		primary = p.ids[0]
	}
	// The requested IDs and migrated origins have already been validated.
	for _, id := range p.ids {
		origin := "chrome-extension://" + id + "/"
		if installContains(origins, origin) {
			continue
		}
		if !p.explicit && !storeOnly {
			if installed, _ := installProfileRootsHaveExtension(ctx, p.profiles, id); !installed {
				continue
			}
		}
		origins = append(origins, origin)
	}
	for _, id := range migrated {
		origin := "chrome-extension://" + id + "/"
		if !installContains(origins, origin) {
			origins = append(origins, origin)
		}
	}
	return origins, primary
}

func installNativeRegistrations(ctx context.Context, c config, browser, extensionID string, preserveOrigins bool, system nativeRegistrationSystem, detected bool) (object, error) {
	if !installContains(installBrowsers, browser) {
		return nil, fmt.Errorf("unsupported browser %q", browser)
	}
	ids, explicit, err := installRequestedExtensionIDs(extensionID, system)
	if err != nil {
		return nil, err
	}
	executable, err := installExecutablePath()
	if err != nil {
		return nil, err
	}
	paths, err := system.lookupPaths(ctx, c, browser)
	if err != nil {
		return nil, err
	}
	var roots []string
	if detected && !explicit {
		// An unreadable profile must not block repair of an existing host.
		// Discovery reports inspection errors separately.
		roots, _ = system.browserProfileRoots(browser)
	}
	launcherPath, launcher := installLauncherForPlatform(c, executable, system.platform)
	files := []nativeRegistrationFile{{launcherPath, launcher, 0755}}
	results := []object{}
	for _, path := range paths {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// Snap and native Chromium may have independent custom allowlists.
		policy := nativeOriginPolicy{
			ids: ids, explicit: explicit, preserve: preserveOrigins,
			profiles: system.profileRootsForManifest(browser, path, roots),
		}
		plan, err := prepareNativeRegistration(ctx, c, browser, policy, system, path, launcherPath)
		if err != nil {
			return nil, err
		}
		files = append(files, plan.file)
		results = append(results, plan.result)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	err = nativeRegistrationTransaction(files, func() error {
		if system.platform == "windows" {
			return system.writeRegistry(ctx, "add", installRegistryKey(browser), "/ve", "/t", "REG_SZ", "/d", paths[0], "/f")
		}
		return os.Chmod(launcherPath, 0755)
	})
	if err != nil {
		return nil, err
	}
	result := object{}
	for key, raw := range results[0] {
		result[key] = raw
	}
	if len(paths) > 1 {
		result["manifestPaths"], result["registrations"] = value(paths), value(results)
	}
	return result, nil
}

func nativeRegistrationResultPaths(result object) []string {
	var paths []string
	if json.Unmarshal(result["manifestPaths"], &paths) == nil && len(paths) > 0 {
		return paths
	}
	return []string{result.text("manifestPath")}
}

func prepareNativeRegistration(ctx context.Context, c config, browser string, policy nativeOriginPolicy, system nativeRegistrationSystem, manifestPath, launcherPath string) (*nativeRegistrationPlan, error) {
	manifest := object{}
	var additionalIDs []string
	var err error
	// Read a legacy browser-only registration for migration, but resolve
	// diagnostics to the directory the browser actually queries.
	sourcePath := manifestPath
	if system.macSharedConsumer(browser) && !installExists(manifestPath) {
		legacy := system.candidates(c, browser)[1]
		if installExists(legacy) {
			sourcePath = legacy
		}
	}
	if data, readErr := os.ReadFile(sourcePath); readErr == nil {
		manifest, err = decodeObject(data)
		if err != nil {
			return nil, fmt.Errorf("cannot update invalid manifest %s: %w", sourcePath, err)
		}
	} else if !errors.Is(readErr, os.ErrNotExist) {
		return nil, readErr
	}
	owners, err := system.registrationOwners(c, browser, manifestPath, manifest)
	if err != nil {
		return nil, err
	}
	if system.sharedRegistration(browser) {
		// Never redirect a shared host belonging to a different bridge home.
		// Ordinary unmarked Chrome upgrades retain the legacy migration path.
		sharedMacOwner := system.macSharedConsumer(browser) || system.macSharedBrowser(browser) && len(owners) > 1
		if sourcePath == manifestPath && len(manifest) > 0 && (sharedMacOwner || manifest[nativeRegistrationOwnersKey] != nil) &&
			(manifest.text("name") != hostName || manifest.text("type") != "stdio" || manifest.text("path") != launcherPath) {
			return nil, fmt.Errorf("shared native host %s belongs to another installation; refusing to redirect it", manifestPath)
		}
		policy.preserve = policy.preserve || system.macSharedBrowser(browser) || len(owners) > 1 || len(owners) == 1 && !installContains(owners, browser)
		// Shared consumers can authorize different BBX IDs at this path.
		// An explicit scoped install must not discard another owner's origins.
		if !installContains(owners, browser) {
			owners = append(owners, browser)
		}
		manifest[nativeRegistrationOwnersKey] = value(owners)
		if sourcePath == manifestPath && system.macSharedConsumer(browser) {
			legacyPath := system.candidates(c, browser)[1]
			if data, readErr := os.ReadFile(legacyPath); readErr == nil {
				legacy, decodeErr := decodeObject(data)
				var legacyOrigins []string
				if decodeErr != nil || json.Unmarshal(legacy["allowed_origins"], &legacyOrigins) != nil {
					return nil, fmt.Errorf("cannot migrate invalid %s manifest %s", browser, legacyPath)
				}
				for _, origin := range legacyOrigins {
					id, parseErr := installParseExtensionID(origin)
					if parseErr != nil {
						return nil, parseErr
					}
					additionalIDs = append(additionalIDs, id)
				}
			} else if !errors.Is(readErr, os.ErrNotExist) {
				return nil, readErr
			}
		}
	}
	if system.platform == "windows" && system.sharedRegistration(browser) && policy.preserve {
		// A browser may already have its own manifest from an older installer
		// even though its primary registry is now shared with other browsers.
		// Carry that allowlist into the shared host instead of silently losing it.
		for _, candidate := range system.candidates(c, browser) {
			if nativeManifestPathsEqual(candidate, manifestPath) {
				continue
			}
			data, readErr := os.ReadFile(candidate)
			if errors.Is(readErr, os.ErrNotExist) {
				continue
			}
			if readErr != nil {
				return nil, readErr
			}
			previous, decodeErr := decodeObject(data)
			if decodeErr != nil {
				return nil, fmt.Errorf("cannot migrate invalid native manifest %s: %w", candidate, decodeErr)
			}
			if previous.text("name") != hostName {
				continue
			}
			var previousOrigins []string
			if err := json.Unmarshal(previous["allowed_origins"], &previousOrigins); err != nil {
				return nil, fmt.Errorf("invalid allowed_origins in %s: %w", candidate, err)
			}
			for _, origin := range previousOrigins {
				id, parseErr := installParseExtensionID(origin)
				if parseErr != nil {
					return nil, parseErr
				}
				additionalIDs = append(additionalIDs, id)
			}
		}
	}
	var existingOrigins []string
	if raw, exists := manifest["allowed_origins"]; exists {
		if err := json.Unmarshal(raw, &existingOrigins); err != nil {
			return nil, fmt.Errorf("invalid allowed_origins in %s: %w", manifestPath, err)
		}
	}
	origins, extensionID := policy.merge(ctx, existingOrigins, additionalIDs)
	manifest["name"], manifest["description"] = value(hostName), value("Browser Bridge native host")
	manifest["path"], manifest["type"], manifest["allowed_origins"] = value(launcherPath), value("stdio"), value(origins)
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, err
	}
	return &nativeRegistrationPlan{
		result: object{"manifestPath": value(manifestPath), "launcherPath": value(launcherPath), "allowedOrigins": value(origins), "extensionId": value(extensionID)},
		file:   nativeRegistrationFile{manifestPath, append(data, '\n'), 0644},
	}, nil
}

func uninstallNativeRegistration(ctx context.Context, c config, browser string) ([]string, error) {
	system, err := nativeRegistrationHostSystem()
	if err != nil {
		return nil, err
	}
	return uninstallNativeRegistrationWithSystem(ctx, c, browser, system)
}
