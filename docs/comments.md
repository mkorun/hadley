# Comments

A site takes comments when its `config.lima` says so; visitors write them in the theme's comment form, the comments
service (`hadley-forms`, `services/forms/`) keeps them, and the site's owner moderates them on their own machine with
`hadley comments`, which writes the approved ones into their article's bundle. The next build shows them.

Visitors need no account and solve no puzzle: the form's own script does a small proof of work (ALTCHA) in the
browser, and nothing is loaded from another server. A comment needs a name and its text; an email address only when
the visitor asks to hear of a reply, and it is never published. The service counts a visitor's address in memory for
its rate limit and does not keep it with the comment. Once moderated, the comments are deleted on the service, email
addresses included; the owner's archive keeps them on their own machine.

```lima
comments:
  enabled:    true
  url:        https://example.org          # where the comments service answers in production
  authorName: Ada                          # the name the owner's replies carry
  archive:    ../private/comments          # the moderation archive, relative to the site's directory
```

## Locally

`hadley dev` starts the service with the site (`docs/dev-server.md`, "Comments"); `hadley dev comments` moderates what
was written there. The local service makes its own admin token, and its archive lies in the site's `.hadley/forms/`,
apart from the production archive.

## In production

The service runs on the site's server, one instance per site (`services/forms/systemd/hadley-forms@.service`), behind
the web server that passes `/api/comment/*` and `/admin/comments` to it. `hadley comments` reaches it at
`comments.url` with the admin token of that instance, taken from `HADLEY_COMMENTS_TOKEN` or else from the file
`~/.config/hadley/comments/<host>.token` (`$XDG_CONFIG_HOME/hadley/…`), `<host>` being the host of `site.origin`. The
file holds the token alone and must be readable by its owner only (mode 600); hadley refuses it otherwise.

`comments.url` is the address of your comments service, such as `https://comments.example.org`. It must start with
`https://`. A publish build stops when it is missing or unusable, and so does `hadley comments`; the message says
what is wrong with it.

The service can tell its owner of each new comment through [ntfy](https://ntfy.sh) (`NTFY_URL`, `NTFY_TOKEN`). With
`SITE_META`, the path of the site's `meta.json` on the server, the notification names the article by its title and
opens it when tapped; `meta.json` is what hadley writes next to a publish build (`.hadley/meta.json`), and the deploy
puts it beside the site's releases.

### Installing the service

Each [release of hadley](https://github.com/mkorun/hadley/releases) has the service for Linux, macOS and Windows, on
amd64 and arm64, as `hadley-forms-<version>-<os>-<arch>.tar.gz` (on Windows `.zip`), with `SHA256SUMS` to check a
download with. The archive holds the program, hadley's licence and those of the Go code in the program, on Linux also
the systemd unit. On a Linux server on amd64, in an empty directory:

```bash
(
  set -e
  version=0.10.0
  file=hadley-forms-$version-linux-amd64.tar.gz
  base=https://github.com/mkorun/hadley/releases/download/v$version
  curl -fL --remote-name-all "$base/$file" "$base/SHA256SUMS"
  grep -Fx "$(sha256sum "$file")" SHA256SUMS
  tar -xzf "$file"
  sudo install -m 755 hadley-forms /usr/local/bin/hadley-forms
  sudo install -m 644 hadley-forms@.service /etc/systemd/system/
  sudo systemctl daemon-reload
  hadley-forms -version
)
```

Before the first start, make the site's data directory, for the user the service runs as, and its secrets:

```bash
site=example.org
sudo install -d -o www-data -g www-data -m 700 "/var/lib/hadley-forms/$site"
openssl rand -hex 32   # once for ADMIN_TOKEN, once for HMAC_SECRET
```

`grep` prints the line of the download in `SHA256SUMS`, and fails when it has none or the hash differs; with `set -e`,
the steps after a failed one do not run. On macOS, `shasum -a 256` takes the place of `sha256sum`. The unit starts
`/usr/local/bin/hadley-forms` as `www-data`, one instance per site; its head comment says what the site's environment
file `/etc/hadley-forms/<site>.env` holds, and `sudo systemctl enable --now hadley-forms@<site>` starts it. After an
update, `sudo systemctl restart 'hadley-forms@*'` restarts them all. A server runs it on Linux or macOS; the program
for Windows is for `hadley dev`, which fetches it itself. To build it from the repository instead, see
[dev-server.md](dev-server.md), "Comments"; `scripts/build-forms.ts` builds the files of a release.

### The web server

The web server passes two paths of the site to its instance, `/api/comment/*` and `/admin/comments`. With Caddy, in the
site's block:

```caddy
handle /api/comment/* {
    reverse_proxy 127.0.0.1:9001
}
handle /admin/comments {
    reverse_proxy 127.0.0.1:9001
}
```

A second site on the same server runs an instance of its own, `hadley-forms@<site>`, with its own data directory,
tokens and `PORT` (9002, say), and the same two paths in its block. The site's Content Security Policy allows
`connect-src 'self'` and `worker-src 'self'`: the form sends to its own origin and solves its challenge in a worker.

## Moderating

`hadley comments` downloads the waiting comments and shows them one at a time, on a screen of its own; when it ends,
the terminal shows again what was there before, and below it how many comments were approved and rejected:

| Key |  |
| --- | --- |
| `a` | approve: the comment, and the reply drafted for it, go into the article's `comments.json` |
| `r` | reject, after a confirmation |
| `e` | edit the comment's text before approving it |
| `n` | a note for the archive, not published |
| `c` | draft a reply, published with the comment when it is approved |
| `m` | write a notification mail as an `.eml` file in `.hadley/mail/`, for a visitor who asked for one |
| `q` | stop; the next `hadley comments` continues where this one stopped |

Every decision is kept in the archive, with the visitor's email address; the archive is the owner's, outside the
site's published files. Once all comments of a download are decided, `hadley comments` deletes them on the service.
The tool speaks the language of `site.default.language` where it has a translation (English, German), else English.

`hadley comments` writes the comments of every article in each run, from its `comments.json`. When one article
fails, the others are still written and the tool names the failure; the next run tries again. A comment that comes
from the service a second time is published once.

## In a theme of your own

hems and punch take comments as they are. Another theme needs four things, which it can copy from hems and style as
its own:

- `templates/partials/comments.sort`, the approved comments: `hadley comments` renders it into the article's
  `_comments.html`, with `comments`, `count`, the number of the comments and their replies, `language` and the theme's
  texts `t`.
- `templates/partials/comment-form.sort`, the button and the form in a dialog: it reads `site.comments.url` and the
  page's `meta.id` and `meta.lang`.
- `assets/js/comments.ts` and `assets/js/comments-worker.ts`, which send the form and solve the challenge.
- The texts under `comments:` in each of the theme's `i18n/<language>.lima`: `comments.heading` holds the forms by
  plural category (`one`, `other`, and any others the language uses). For English:

  ```lima
  comments:
    heading:
      one: comment
      other: comments
  ```

  The template selects the word with galley's `plural` filter:

  ```
  <h2>{ count } { count | plural(language, t.comments.heading) }</h2>
  ```

A theme may write its heading another way, from texts of its own, and count as it likes: a theme copied before
`count` came counts the comments without their replies with `{@const count = comments | length}`, which takes the
place of hadley's `count` and keeps working.

With comments on, each build checks that the theme can write its comments in every language of the site. When the
template or a text is missing, the build stops and names the language and what is missing.

The article template writes both where the comments belong, below the text:

```
{@raw html.comments ?? ''}
{@partial partials/comment-form.sort}
```
