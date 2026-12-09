# Bundled third-party software

Besides Misskey itself (AGPL-3.0, see `LICENSE` and `COPYING`; the corresponding source of the modified version is
this repository: https://github.com/0x00-Migration/app-misskey-0x7C45), the Dopame OS package of this app contains the
programs below. This file, `LICENSE` and `COPYING` are shipped in the package (`acde.config.jsonc`, `backend.files`).

## Valkey 9.0.8

- Shipped: `vendor/valkey/bin/valkey-server` (built from source by `scripts/valkey.sh`, stripped) and its licence file
  `vendor/valkey/COPYING` next to it in the package.
- Source: https://codeload.github.com/valkey-io/valkey/tar.gz/refs/tags/9.0.8,
  sha256 `bd14f6fb0ee8d5c0e7e78073ef9cb24168bddebbe1b0fbf057e1b8d4f342b585` (checked by the build), unmodified;
  built with `make BUILD_TLS=no USE_SYSTEMD=no`.
- Licence: BSD-3-Clause (Copyright (c) 2024-present, Valkey contributors; Copyright (c) 2006-2020, Redis Ltd.); full
  text in `COPYING`. The binary also contains code Valkey vendors in `deps/` (jemalloc, Lua, hiredis, linenoise,
  hdr_histogram, fpconv), under their own permissive licences in the Valkey source tree.

## PostgreSQL 18.7

- Shipped: `node_modules/@embedded-postgres/linux-x64/native/` (`bin/`, `lib/`, `share/`), the prebuilt binaries of
  the npm package `@embedded-postgres/linux-x64@18.7.0-beta.19`
  (https://github.com/leinelissen/embedded-postgres, MIT, Copyright (c) 2022 Lei Nelissen), which are based on
  zonky's embedded-postgres-binaries (https://github.com/zonkyio/embedded-postgres-binaries). Not modified. The
  package's licence is shipped next to them (`node_modules/@embedded-postgres/linux-x64/LICENSE.md`).
- PostgreSQL source: https://www.postgresql.org/ftp/source/v18.7/
- Licence: the PostgreSQL Licence (https://www.postgresql.org/about/licence/):

> PostgreSQL Database Management System
> (also known as Postgres, formerly known as Postgres95)
>
> Portions Copyright (c) 1996-2026, The PostgreSQL Global Development Group
>
> Portions Copyright (c) 1994, The Regents of the University of California
>
> Permission to use, copy, modify, and distribute this software and its documentation for any purpose, without fee,
> and without a written agreement is hereby granted, provided that the above copyright notice and this paragraph and
> the following two paragraphs appear in all copies.
>
> IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR
> CONSEQUENTIAL DAMAGES, INCLUDING LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS DOCUMENTATION, EVEN IF
> THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
>
> THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
> WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE. THE SOFTWARE PROVIDED HEREUNDER IS ON AN "AS IS"
> BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR
> MODIFICATIONS.

- Libraries shipped with it in `native/lib` (as built by the binaries' maintainers; their licences, see each project):
  OpenSSL 1.1 `libssl`/`libcrypto` (OpenSSL License and SSLeay License, https://www.openssl.org/source/license-openssl-ssleay.txt;
  "This product includes software developed by the OpenSSL Project for use in the OpenSSL Toolkit
  (http://www.openssl.org/)" and "This product includes cryptographic software written by Eric Young
  (eay@cryptsoft.com)"), ICU 60 (Unicode/ICU License, https://github.com/unicode-org/icu/blob/main/LICENSE),
  libxml2 and libxslt (MIT), liblzma (public domain), OSSP uuid (MIT-style), zlib (zlib License).

## npm packages from Misskey's production dependencies

`upstream/node_modules` in the package holds the dependencies Misskey's built backend imports (pruned by
`scripts/prune-upstream.ts`); each package keeps its own `LICENSE` and `package.json` there. The ones with a licence
other than MIT/ISC/BSD/Apache-2.0 worth naming:

- `@img/sharp-libvips-linux-x64@1.3.4` (libvips and its bundled image libraries, prebuilt for sharp): LGPL-3.0-or-later,
  source https://github.com/lovell/sharp-libvips (v1.3.4); `sharp@0.35.5` itself is Apache-2.0.
- `@misskey-dev/emoji-assets@17.0.3` (emoji images): MIT AND CC-BY-4.0 (Twemoji, Fluent Emoji and others; licence
  files in the package).
- `argparse@3.0.4` (a dependency of `js-yaml`, which reads Misskey's configuration): PSF-2.0 (Python Software
  Foundation License 2.0: a port of Python's argparse module; licence file in the package).
