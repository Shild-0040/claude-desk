# Third-party notices

Claude Desk is distributed under the [MIT License](LICENSE). It depends on and
redistributes the following third-party software. Their licenses apply to those
components; nothing in the MIT License restricts rights granted by them.

## Bundled in the browser client (`public/vendor/`)

| Component | Version | License | Copyright / project |
| --- | --- | --- | --- |
| marked (`marked.umd.js`) | 18.4.4 | MIT | Copyright (c) 2018-2026 MarkedJS; (c) 2011-2018 Christopher Jeffrey — <https://github.com/markedjs/marked> |
| highlight.js (`highlight.min.js`) | 11.11.1 | BSD-3-Clause | Copyright (c) 2006-2024 Josh Goebel and other contributors — <https://github.com/highlightjs/highlight.js> |
| DOMPurify (`purify.min.js`) | 3.5.2 | Apache-2.0 OR MPL-2.0 (dual) | Copyright (c) Cure53 and other contributors — <https://github.com/cure53/DOMPurify> |

The original copyright and license headers are kept at the top of each
minified file. Full license texts are available in the upstream projects and
their published packages. DOMPurify is redistributed here under its
Apache License 2.0 option.

## Runtime dependencies

| Package | Version | License | Used by |
| --- | --- | --- | --- |
| localtunnel | 2.0.2 | MIT | Optional legacy tunnel child process only (`scripts/tunnel-localtunnel-runner.mjs`) |

Installing the project also pulls localtunnel's transitive dependencies as
pinned in `package-lock.json`.

## Development and deployment dependencies

The relay Worker is built and deployed with Wrangler (`devDependencies`, pinned
in `relay/worker/package-lock.json`), which pulls its own set of MIT/Apache/
BSD-licensed packages. They are not part of the runtime code shipped in this
repository. Run `npm ls --all` or `npx license-checker` after `npm ci` to print
the complete dependency tree and licenses for your installed versions.

## Upstream products and trademarks

Claude, Claude Code and Anthropic are trademarks or products of Anthropic.
DeepSeek and DeepSeek Harness are products of their respective owners.
Cloudflare, Workers, Durable Objects and Wrangler are trademarks or products of
Cloudflare, Inc. This project is independent and is not affiliated with,
endorsed by or sponsored by any of these companies. Integration code merely
interoperates with software you install and operate yourself.
