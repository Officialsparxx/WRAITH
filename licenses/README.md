# Supplemental notices for the Windows build

The portable build includes WRAITH's GPL-3.0-or-later license, source and build instructions. `scripts/package-windows.py` gathers dependency notices from the installed lockfile versions and includes the unchanged MPL crate archives with Cargo.lock checksums. The inventory includes build dependencies. Licensing should be reviewed again before distributing a new dependency set.

- `webview2-rs-MIT.txt` is the upstream [webview2-rs license](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE). The license is identical at [the macros revision](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE). The three webview2-com packages omit it from their crate roots.
- `WebView2Loader-LICENSE.txt` and `WebView2Loader-NOTICE.txt` come from [Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47). Its x64 static loader matches the file in webview2-com-sys 0.39.1. The packaging script checks the loader digest. The WebView2 Runtime itself is a separate system prerequisite.
- The alloc-stdlib 0.3.0 archive omits a root license text. The [upstream license](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) matches the bundled alloc-no-stdlib 3.0.0 license. The Servo selectors package uses the MPL 2.0 text included with cssparser.
- See `public/licenses/` for the two bundled font licenses. See `Cargo.lock` and `package-lock.json` for exact dependency versions.
