# Changelog

## [0.5.5](https://github.com/meysam81/prune/compare/v0.5.4...v0.5.5) (2026-12-14)


### Build & Dependencies

* **e2e:** render directory-listing images with bun run store ([#42](https://github.com/meysam81/prune/issues/42)) ([506797f](https://github.com/meysam81/prune/commit/506797f55e93824ebdf58c17a20cf2b6cd4a981f))

## [0.5.4](https://github.com/meysam81/prune/compare/v0.5.3...v0.5.4) (2026-12-13)


### Features

* **board:** offer a new version in a toast, with Reload on the stale-version notices ([#39](https://github.com/meysam81/prune/issues/39)) ([f3e746b](https://github.com/meysam81/prune/commit/f3e746b4f124144aea38f211b1158bbdde319016))
* **sync:** poll every 5 s while visible, so a change on another device shows within seconds ([#40](https://github.com/meysam81/prune/issues/40)) ([a21d364](https://github.com/meysam81/prune/commit/a21d364ead9224731cb6f3d8853af0fc0c6c89cc))

## [0.5.3](https://github.com/meysam81/prune/compare/v0.5.2...v0.5.3) (2026-12-12)


### Features

* **ui:** set a task's priority from the badge on its card ([#37](https://github.com/meysam81/prune/issues/37)) ([84edf4c](https://github.com/meysam81/prune/commit/84edf4c648dac3215aed2c54432bcf00452eaa22))


### Chores

* prepare release 0.5.3 ([73a7484](https://github.com/meysam81/prune/commit/73a74840f47aa382571120848f21c52ba72cbc70))

## [0.5.2](https://github.com/meysam81/prune/compare/v0.5.1...v0.5.2) (2026-12-12)


### Bug Fixes

* **ci:** remove release-please dependency to run standalone ([269f88f](https://github.com/meysam81/prune/commit/269f88fbeff42972915b02cf618c89c936e371bf))
* **ui:** stop iOS zooming on a double tap and on a focused field ([#35](https://github.com/meysam81/prune/issues/35)) ([8a17b65](https://github.com/meysam81/prune/commit/8a17b65f4be1e2ac9eb1b5ff6a2b4ef23f4ea47e))

## [0.5.1](https://github.com/meysam81/prune/compare/v0.5.0...v0.5.1) (2026-12-11)


### Bug Fixes

* **ci:** make the MCP release survive a slow registry and a re-run ([#33](https://github.com/meysam81/prune/issues/33)) ([0526976](https://github.com/meysam81/prune/commit/05269762691530fd4cb0bbdff9ea6284d8e59e89))

## [0.5.0](https://github.com/meysam81/prune/compare/v0.4.0...v0.5.0) (2026-12-11)


### Features

* **mcp:** a local MCP server for AI agents ([#27](https://github.com/meysam81/prune/issues/27)) ([9097dbd](https://github.com/meysam81/prune/commit/9097dbdefcdbe655527e2db3718a1d8b10cc17e0))
* **mcp:** publish the local MCP server on each release ([#29](https://github.com/meysam81/prune/issues/29)) ([684e1ec](https://github.com/meysam81/prune/commit/684e1ec2c652fa1cc211cec646d1cb0d04e9c45e))
* **web:** a sponsor link in the footer ([#30](https://github.com/meysam81/prune/issues/30)) ([2e5dc65](https://github.com/meysam81/prune/commit/2e5dc65f4ad27846250bca2f62c644c816e9f2a8))
* **web:** the landing page names projects, notes, keys, undo, desktop reminders and dark mode ([#31](https://github.com/meysam81/prune/issues/31)) ([99b6832](https://github.com/meysam81/prune/commit/99b68320dc69d363f711f54a15d8065f03779d74))

## [0.4.0](https://github.com/meysam81/prune/compare/v0.3.0...v0.4.0) (2026-12-11)


### Features

* **board:** one header and footer, click-outside dialogs, a shorter Data menu, and the .ics export is removed ([#23](https://github.com/meysam81/prune/issues/23)) ([c525349](https://github.com/meysam81/prune/commit/c525349bd1df6f4517bc77afff9636b5db8d46e3))
* **web:** a landing page that says what you get, with a sitemap and social tags ([#24](https://github.com/meysam81/prune/issues/24)) ([b2e4b3b](https://github.com/meysam81/prune/commit/b2e4b3b038d7e4a3602d9def2d187845f4269a97))
* **web:** an agents page, in builds that name a published MCP version ([#25](https://github.com/meysam81/prune/issues/25)) ([1f1a3e6](https://github.com/meysam81/prune/commit/1f1a3e60bd0d76f105cc4a9c777bb5d2d3310a10))

## [0.3.0](https://github.com/meysam81/prune/compare/v0.2.0...v0.3.0) (2026-12-10)


### Features

* **web:** cookieless visit statistics through a PostHog proxy, off by default ([#21](https://github.com/meysam81/prune/issues/21)) ([6ea2854](https://github.com/meysam81/prune/commit/6ea28546db128c596912ca29c0c14c3561938f5d))

## [0.2.0](https://github.com/meysam81/prune/compare/v0.1.0...v0.2.0) (2026-12-10)


### Features

* **board:** due dates, a daily reminder and an .ics export ([#14](https://github.com/meysam81/prune/issues/14)) ([6b0b12c](https://github.com/meysam81/prune/commit/6b0b12ca731656d6013b13d2bdeaa3502677f1b3))
* **legal:** privacy and terms for sync ([#11](https://github.com/meysam81/prune/issues/11)) ([f9fc38c](https://github.com/meysam81/prune/commit/f9fc38c71be848ecd420de2ffcd9c31419f8801e))


### Bug Fixes

* **server:** a body on GET or DELETE is refused, the clean-up skips a pass on a clock jump, and tests from the final review ([#20](https://github.com/meysam81/prune/issues/20)) ([c0625af](https://github.com/meysam81/prune/commit/c0625af4dbbde06368858ca0ecf26548fd829d41))
* **sync:** a capability probe that stalled is tried again instead of blaming the browser ([#15](https://github.com/meysam81/prune/issues/15)) ([6b9da9c](https://github.com/meysam81/prune/commit/6b9da9c309567ec83ce877d819cbe69c4a29662d))
* **sync:** the board-gone choices follow the spec, a readable privacy link, and smaller fixes from the final review ([#19](https://github.com/meysam81/prune/issues/19)) ([6dfe0d7](https://github.com/meysam81/prune/commit/6dfe0d7832015a87bddabe6671f1f817d0b06367))

## 0.1.0 (2026-12-09)


### Features

* **board:** schema v2, purge entries and a pure sync merge ([#2](https://github.com/meysam81/prune/issues/2)) ([c55a6a9](https://github.com/meysam81/prune/commit/c55a6a949c2953515100951c05b9d22090405d0e))
* **board:** the signed board API ([#10](https://github.com/meysam81/prune/issues/10)) ([eac4178](https://github.com/meysam81/prune/commit/eac4178dc17e96026cf2bb075002b335920557d7))
* M1 board ([#1](https://github.com/meysam81/prune/issues/1)) ([d96eb0a](https://github.com/meysam81/prune/commit/d96eb0ab04ad3eb3fc321576436d0f946f4bf29c))
* **server:** release pipeline and API skeleton ([#4](https://github.com/meysam81/prune/issues/4)) ([73cf81d](https://github.com/meysam81/prune/commit/73cf81df1537e56d5ba2593a441f47e8310a460f))
* **sync:** client base: PUBLIC_API_URL, hardened request() ([#3](https://github.com/meysam81/prune/issues/3)) ([95ab02a](https://github.com/meysam81/prune/commit/95ab02ab8d20a5a587d11e07bf106f28a7a3915c))
* **sync:** kit-derived keys, envelope v1, request signing, key store, bounded ALTCHA ([#5](https://github.com/meysam81/prune/issues/5)) ([c7bc90c](https://github.com/meysam81/prune/commit/c7bc90c1258025337a502bc39e50107d4105e69f))
* **sync:** sync dialog and status ([#9](https://github.com/meysam81/prune/issues/9)) ([2640b01](https://github.com/meysam81/prune/commit/2640b01a08f635161c920d92e525609e3d07597a))
* **sync:** sync engine with a fake-API test suite ([#8](https://github.com/meysam81/prune/issues/8)) ([6459379](https://github.com/meysam81/prune/commit/645937945f032600665b41f525e44aa7eb2843f9))


### Bug Fixes

* **sync:** a tab that waits on another tab's flow catches up, and a lost turn-on race is announced ([#12](https://github.com/meysam81/prune/issues/12)) ([320cc08](https://github.com/meysam81/prune/commit/320cc08a2ef158eab4612fea4120cb14c402d737))
