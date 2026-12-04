# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Manifest V3 Chrome extension that shows the Bitbucket (Server/Data Center) pull requests of a Jira issue on the Jira issue page, and optionally rewrites Jira links on Bitbucket pages. Plain JavaScript, no dependencies, no `package.json`, no build step and no tests: the repository folder is loaded as-is through `chrome://extensions/` -> "Load unpacked".

## Commands

There is nothing to build or install. To try a change, click the refresh icon on the extension card in `chrome://extensions/` and reload the Jira/Bitbucket tab (content scripts only reach pages loaded after the refresh).

The only automated check is the syntax check the release workflow runs. Run it locally (Git Bash) before committing:

```bash
find src -name '*.js' -print0 | while IFS= read -r -d '' f; do
  case "$f" in src/content/*) t=commonjs ;; *) t=module ;; esac
  node --input-type="$t" --check < "$f" || echo "FAIL: $f ($t)"
done
```

Releases: bump `version` in `manifest.json`, push, then run the **Release** workflow (`.github/workflows/release.yml`, manual `workflow_dispatch`). It refuses a version whose `v<version>` tag already exists, and zips only `manifest.json`, `icons/` and `src/`.

## Architecture

Three kinds of code, with different module rules:

- **Service worker** (`src/background/`, ES modules, entry `service-worker.js`): all Bitbucket REST calls happen here (avoids CORS and keeps the token out of page context). It routes `chrome.runtime` messages through the `MESSAGE_HANDLERS` map keyed by `request.action`; to add a message type, add a handler there. Handlers resolve to the response object; errors come back as `{ success: false, error: '<CODE>', message }`.
- **Extension pages** (`src/options/`, `src/popup/`, ES modules via `<script type="module">`): they can import from `src/shared/`.
- **Content scripts** (`src/content/jira/`, `src/content/bitbucket/`): classic scripts, they cannot import anything. Shared constants are duplicated at the top of each file, and they talk to the background only via `chrome.runtime.sendMessage` and read settings straight from `chrome.storage.local`.

### No hard-coded domains

The Jira and Bitbucket hosts are user configuration, not part of the manifest. The manifest only declares `optional_host_permissions: https://*/*`. The options page requests host permission for the two configured domains at save time (and revokes old ones), and `background/content-scripts.js` registers the content scripts at runtime with `chrome.scripting.registerContentScripts` for each domain that is configured and granted. Re-registration runs on install, on any `jiraDomain`/`bitbucketDomain` storage change and on permission add/remove, serialized through a promise chain to avoid duplicate-ID errors. So a content script that "does not run" is usually a missing domain or permission, not a manifest issue.

### Settings in `chrome.storage.local`

- Options page: `jiraDomain`, `bitbucketDomain` (bare host names, normalized by `shared/domains.js` `normalizeDomain`), `bitbucketToken`, `searchRepositories` (`[{ projectKey, repoSlug }]`).
- Popup: feature toggles `includeSearchPRText`, `autoLoadData`, `rewriteJiraLinks`. The checkbox element IDs are the storage keys.

### PR lookup flow (`background/pull-requests.js`)

1. Auth (`auth.js`): Bearer token from `bitbucketToken`, else the `BITBUCKETSESSIONID` cookie of the Bitbucket domain; validated against `/rest/api/latest/projects`.
2. Commits linked to the Jira key: `/rest/jira/latest/issues/{key}/commits`.
3. PRs per commit: `/rest/api/latest/projects/{project}/repos/{repo}/commits/{id}/pull-requests`, in batches of `MAX_PARALLEL_REQUESTS`.
4. If `includeSearchPRText` is on: PR title search (`filterText=<key>`) in each repository of `searchRepositories`.
5. Results deduplicated by PR URL.

Two cache layers: an in-memory map in the service worker (`CACHE_DURATION`, 5 s) and per-tab `sessionStorage` in the Jira content script with no expiry (cleared on reload).

The Jira content script runs on every page of the Jira domain, because Jira is a SPA (issues also open in a dialog or side panel from filters and boards). On each DOM change (throttled) it reads the issue key from the issue breadcrumb, else from the `selectedIssue` query parameter, else from `/browse/<KEY>` in the path, and re-places its "Bitbucket" button and its "More actions" (3 dots) menu item for that key. `BUTTON_PLACEMENTS` lists the button containers in order of preference: the new issue view first, then the classic one, so a Jira UI rollback keeps working. The menu item clones the styling of an existing item of the menu.

### Options page repository picker

`background/repositories.js` pages through `/rest/api/latest/repos` with the token/domain currently typed in the form (not the saved ones), and `options/repository-picker.js` renders the filterable checklist. Selected repositories that no longer exist stay selected and are shown as "not found".

## Documentation

`README.md` documents user-facing behaviour (configuration steps, error cases, release process). Keep it in sync when changing settings, messages or the release workflow.
