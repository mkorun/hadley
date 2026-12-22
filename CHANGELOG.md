# Changelog

All notable changes to `@mkorun/hadley` are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and hadley's versions follow
[Semantic Versioning](https://semver.org/).

## [0.13.0] — 2026-12-22

hadley reads front matter and `config.lima` with Lima for TypeScript 2.5, which implements Lima 2.3: a key may hold a
`/` after its first character, so a field can be named `autor/in`. Every file that read before reads as before. The
release workflow takes each artifact by the ID of the job that built it.

### Changed

- A key of front matter or of `config.lima` may hold `/` after its first character, as YAML reads it: `autor/in: Noa`.
  A key that starts with `/` stays refused, and its error says to quote it. A key with another character Lima keys do
  not hold, such as `autor+in`, has an error that names that character and says to quote the key.
- Reading front matter and `config.lima` is faster, most under Node.js.
- The release workflow downloads each artifact by the ID that the job that uploaded it hands on, never by its name,
  and checks right before each download that it received one ID. A release whose artifact is missing or replaced
  stops before it publishes. The gate holds these rules for the release workflow and for the binaries it takes from
  the check workflow.

## [0.12.0] — 2026-12-15

The block editor checks every change before it saves: a page that builds keeps building, and a page ready to publish
stays ready. A page that cannot publish yet stays editable and says why. The editor loads during the first dev build
and stays usable after a failed one.

### Changed

- The block editor checks every change, including undo, redo and restore, on two levels. “Builds” checks that the
  reader accepts the page's file, the theme has its template and its address is free. “Publishes” also checks its
  front matter and text, with drafts judged as published. The editor refuses a regression on either level. Other
  build failures are reported by the dev server. The check uses the latest build that reached rendering and the
  addresses claimed by the editor since then.
- A page that cannot publish yet stays editable. Its front matter badge shows the reasons, or the bottom-right
  control where the theme has no marked title or the page has no front matter.
- The editor loads during the first dev build, and its requests for a page wait for that build. A page no build has
  written yet can be edited once a build succeeds.
- After a failed build, the editor stays usable and undo takes a change back. A saved page the build did not rewrite
  can be edited again after undo or after a build that writes it.
- Saves rename a replacement over the page, requiring directory write permission. Other hard links keep the old bytes.
- New block writes the text below its neighbour. Markanto can read it as part of that block, including another item
  in a list. U+FEFF alone makes a paragraph. New block input that yields no content stays in the field.

### Fixed

- A field on an unchanged page can still be saved after a rebuild. A reload waits for an open field, and leaving edit
  mode or unloading the page asks before discarding unsaved text.
- The editor checks the file's byte revision before replacing it and refuses to edit invalid UTF-8. A write keeps
  recoverable versions, and a failed change preserves redo.

## [0.11.0] — 2026-12-14

hadley splits a page into its front matter and its text with Lima 2.2, as Lima's front matter fences specify. Pages
that start with `---` and close with a line of `---` read as before; a few rare files read differently (below). The
block editor saves pages whose front matter refers to `content/meta`, and `hadley dev` gives the editor to pages whose
address holds a dot. The comments service is built with Go 1.27.5.

### Security

- The comments service is built with Go 1.27.5. Its `net/http` and `encoding/json` no longer let a request use
  excessive CPU or memory (GO-2026-7052, GO-2026-7051, GO-2026-7038) or pool an HTTP/2 connection to an HTTPS proxy
  under the target's authority (GO-2026-7049).

### Changed

- hadley uses Lima 2.2.0 and splits a page into its front matter and its text with Lima's `splitFrontMatter`, as
  Lima's [front matter fences](https://limaformat.dev/docs/front-matter-fences/) specify, instead of by a rule of its
  own. Some files read differently:
  - A lone CR ends a line, as LF and CRLF do: a file with such line ends has its front matter read; it was text.
    After a closing `---` line that a lone CR ends, the text starts with the next character; it started with the CR,
    which Markanto refuses.
  - A file that is `---` alone, without a line break, has a front matter that no line closes, which is a problem; it
    was a horizontal rule.
  - Only spaces and tabs may follow `---` on its line: after a no-break space, a form feed or other whitespace, the
    line neither opens nor closes the front matter; it did.
  - `---` after a Unicode line or paragraph separator (U+2028, U+2029) closes nothing; it closed the front matter in
    the middle of a value.
  - Lima reads the front matter as it stands, no longer trimmed. An indented first line and a no-break space after
    the last value are refused with Lima's message; they were read. Spaces and tabs that end the last line of a `|`
    block at the end of the front matter stay in its value; they were dropped. A tab on an empty line that ends such a
    block is refused, as on any empty line of a block; the line was dropped. The line end of the last line counts
    towards the 65,536 bytes Lima takes of a document: a front matter of exactly that size before it is refused; it
    was read.
  - A byte order mark right after the closing `---` line is passed over; it was a character of the text.
  - An error in the front matter names its line as Lima counts it, also where lines end with a lone CR.

### Fixed

- An error in the front matter shows what Lima quotes of it as it stands: of a line `bad at line 8`, the message lost
  `at line 8`.
- A problem of a front matter field names the line of its key as Lima reads it: `og:` was placed on the line of an
  `og:image:` above it, and a key in quotes had no line, nor had one written under another name that `config.lima`
  gives its field.
- The block editor, saving a block's text, takes as blank what Markanto does, a line of nothing but spaces and tabs:
  it dropped a line of U+FEFF alone, a character of the text, with its line end. A line of other whitespace alone,
  which Markanto refuses, is refused with its message; it was dropped.
- The block editor says of a file with a lone carriage return that it holds one; it said that the file mixes LF and
  CRLF line ends.
- The block editor reads a page it saves as the build reads it, with the files of `content/meta` and the other names
  `config.lima` gives a field: it refused every edit of a page whose front matter refers to such a file, as
  `author: $(persons/ada)` does.
- `hadley dev` gives a page whose address holds a dot, such as `/notes/2026-12-14-v1.2.0/`, the block editor and the
  update in place: an address that ends in `/` is a page. It took every address with a dot for a file.

## [0.10.1] — 2026-12-09

hadley reads front matter and configuration with Lima 2.1. hadley reads them strictly, and strict reading accepts the
same documents with the same values as in Lima 2.0. The starters build as with 0.10.0.

### Changed

- hadley uses Lima 2.1.0. A date-time written as in Jekyll, such as `2024-01-01 10:00:00 +0100`, is still refused, and
  Lima's message now gives its spelling: `2024-01-01T10:00:00+01:00`. The
  [Lima changelog](https://github.com/limaformat/lima/blob/v2.1.0/js/CHANGELOG.md) lists every change.

## [0.10.0] — 2026-12-08

hadley reads front matter and configuration with Lima 2.0, which reads YAML front matter the way YAML does, or tells
you why not. Front matter that YAML reads the same way builds as before; the few forms Lima 0.9 read in its own way
are now read as YAML reads them, or refused with a message that names the fix. The starters build as with 0.9.1.

### Changed

- hadley uses Lima 2.0.0. A date with a time needs its seconds, as in `publishFrom: 2026-12-08T09:50:00+01:00`; Lima's
  message says to add `:00`. A no-break space after a value is text, as in YAML, and Lima warns about it. The
  [Lima changelog](https://github.com/limaformat/lima/blob/v2.0.0/js/CHANGELOG.md) lists every change in reading.
- The user configuration is read strictly: a mistake in it stops hadley with Lima's message instead of being skipped.
- The hems starter quotes its postal code (`"00000"`), which YAML would read as a number.

## [0.9.1] — 2026-12-03

hadley reads content with Markanto 0.5.1 (language 0.3.2), which parses and formats faster. Content reads and builds
as with 0.5.0.

### Changed

- hadley uses Markanto 0.5.1: on Bun, it parses content in about half the time. The
  [Markanto changelog](https://github.com/markantolang/markanto-js/blob/v0.5.1/CHANGELOG.md) lists every change.

## [0.9.0] — 2026-12-03

hadley reads content with Markanto 0.5.0 (language 0.3.1), whose writer reads back what it writes. Some content reads
differently or is refused with a message that names the fix.

### Changed

- hadley uses Markanto 0.5.0. A link's brackets are read in one pass from the left, as CommonMark does: ``[a `]` b](u)``
  and `[a [b] c](u)` are links, and so is `name[T]()` with an empty destination; write `\]` before `(` to keep such
  text. A table row is cut at its pipes before anything else, as GFM does: ``| `a|b` |`` has two cells; write `\|`
  for a pipe in a cell. `<i>a --b *c</i>` is an error, as `<i>a *c</i>` was. The
  [Markanto changelog](https://github.com/markantolang/markanto-js/blob/v0.5.0/CHANGELOG.md) lists every change to
  how content is read.

## [0.8.0] — 2026-12-01

hadley reads content with Markanto 0.4.1 instead of 0.3.0, which could take quadratic time or overflow the stack on
hostile content. It requires Node.js 24.18.0 or later, and sharp 0.35.6 keeps colour profiles intact.

### Security

- hadley uses Markanto 0.4.1. Markanto 0.4.0 fixed quadratic parse and format time and a stack overflow on deeply
  nested inline content
  ([GHSA-wwq7-2jx8-hcjx](https://github.com/markantolang/markanto-js/security/advisories/GHSA-wwq7-2jx8-hcjx)); 0.4.1
  formats about a quarter faster. The
  [Markanto changelog](https://github.com/markantolang/markanto-js/blob/v0.4.1/CHANGELOG.md) lists the changes to how
  content is read.

### Changed

- The npm package requires Node.js 24.18.0 or later.
- The release programs carry Bun 1.4.5.
- The package requires sharp 0.35.6 (libvips 8.18.8), which fixes a possible corruption of a
  retained ICC profile; the release programs carry it.

## [0.7.0] — 2026-11-26

galley 0.6.0 reads every `{` in a template as a tag. Each build checks the comments templates, the comment
heading counts replies, and a crash of `hadley comments` no longer loses a reply.

### Changed

- galley 0.6.0 replaces 0.5.0. In template text, inline scripts and styles included, write `\{` for a literal opening
  brace; a `{` that begins no tag galley can read stops the build. A partial's path may not hold quotes.
  [galley's changelog](https://github.com/mkorun/galley/blob/v0.6.0/CHANGELOG.md) says what else changed.
- hadley ignores `strictBraces` in `config.lima`, so remove it.
- With comments on, each build checks that the theme can write its comments in every language of the site. When the
  template or a text is missing, the build stops and names the language and what is missing (docs/comments.md).
- `comments.url` is the address of the comments service and must start with `https://`. A publish build stops when it
  is missing or unusable, and so does `hadley comments`.
- `hadley comments` writes the comments of every article in each run, from its `comments.json`. When one article
  fails, the others are still written and the tool names the failure; the next run tries again. A comment that comes
  from the service a second time is published once.
- The comment heading of hems and punch counts the replies too: three comments with two replies read "5 comments".
  `hadley comments` gives a theme's comments template this number as `count`, and the build checks the template with
  it; a theme copied earlier keeps its own count (docs/comments.md, "In a theme of your own").
- `hadley dev` warns of an article or essay without a `description`, drafts too but not archived ones, and says that
  the first words of its text stand in for it and how to give it one. A publish build no longer warns of it; pages are
  left alone.

### Fixed

- An archived article has left its series in every build, dev builds included: it shows no series box, and the other
  parts count without it. hems and punch no longer write `Part 0 of 2` on it (docs/site.md, "Collections").
- hems writes no `<time>` for a featured article without a date, as its list of articles and punch already do.
- hems and punch write no empty line of details (`entry-meta`) above a title, on the home page, an article or a note,
  when the entry has none of its parts: no label, category, date, reading time or badge.
- A reply drafted in `hadley comments` is no longer lost when the tool stops after it published the comment and before
  the reply: the next run publishes the reply, once, and the comment still once.
- `hadley dev` writes the search index of a rebuild before it reloads the page, so a page that loads the search at
  that moment no longer shows Vite's error overlay. The reload waits for the index.
- `hadley dev` no longer crashes on Windows in a site opened under a short name, such as `C:\Users\RUNNER~1`.

## [0.6.1] — 2026-11-25

An archived page no longer stops a build with `strictUndefined`. New sites start with both strict options.

### Changed

- hems and punch pick the comment heading by the language's plural rules (`comments.heading`,
  [docs/comments.md](docs/comments.md)). Themes copied earlier keep working.
- New sites start with `strictBraces: true` and `strictUndefined: true`: galley stops at a `{ … }` it cannot read,
  and at an undefined output, loop collection, constant or first pipe input outside a condition.

### Fixed

- A page no language lists, such as an archived one, gets an empty `translations`; with `strictUndefined`,
  `{#each translations}` stopped the build there.
- hems and punch leave out an absent description and absent parts of the imprint, with their headings.

## [0.6.0] — 2026-11-25

galley 0.5.0 brings `{:else}` for loops, snippets with several parameters, `oneOf` and `plural`, and two strict
options that a site turns on in `config.lima`.

### Changed

- galley 0.5.0 replaces 0.4.0. A site's own templates may need changes to bindings, attributes, script/style values,
  paths, pipes or snippet calls; [galley's changelog](https://github.com/mkorun/galley/blob/v0.5.0/CHANGELOG.md)
  says how to migrate each case. The six sites built with hadley build byte for byte the same.

### Added

- `config.lima` passes `strictBraces` and `strictUndefined` to galley for every theme template, including comments,
  and for field templates; both stay off unless set ([docs/config.md](docs/config.md#building)).

## [0.5.3] — 2026-11-24

galley 0.4.0 closes ways past its check of URL attributes, and quad 0.2.0 changes whitespace only where a browser
renders the same.

### Security

- galley 0.4.0 replaces 0.3.4 ([GHSA-pr8f-mr2x-p6gc]). In 0.5.2, content rendered through a template of certain
  shapes could write a `javascript:` or `data:` URL into `href`, `src` or another URL attribute. Update if people
  other than you write the content of your site.

### Changed

- galley 0.4.0 reads a template as a browser reads it and refuses markup it cannot read with certainty. A theme
  template that 0.5.2 built may now stop with an error that names the line; galley's changelog says how to migrate
  each case. The six sites built with hadley build byte for byte the same.
- quad 0.2.0 formats the pages. A tag that is not regular is copied as written instead of repaired, and an element
  outside the block list stays in the line of its text. Built with it, 112 of the 124 changed pages of the six sites
  show the same text; the other 12 now show a space at the end of inline code (`` `: ` ``) that 0.1.5 removed, or no
  longer show whitespace that 0.1.5 added inside `<pre>`.

[GHSA-pr8f-mr2x-p6gc]: https://github.com/mkorun/galley/security/advisories/GHSA-pr8f-mr2x-p6gc

## [0.5.2] — 2026-11-16

Lima 0.9.0 and Markanto 0.3.0: a `#` in front matter starts a comment only after a space, lists read as writers
indent them, and what Markanto reads otherwise than the text may mean reaches the author.

### Added

- A build and `hadley dev` pass on what the Markanto parser reads otherwise than the text may mean, as a hint with its
  line: an indented block, which Markanto reads as a paragraph and not as code, says to write a fenced code block. A
  hint leaves the build green; `hadley dev` shows it for a draft too.

### Changed

- Lima 0.9.0 (Lima Core 1.3) reads the front matter, `config.lima` and every other Lima file of a site:
  - A `#` starts a comment only at the start of a value or after a space: `https://example.org/x#top` and `C# and F#`
    keep their `#`, where 0.5.1 cut the value there without a word.
  - An unquoted value that starts with `*`, `&` or `!`, such as `title: *New* today`, stops the build with a message to
    quote it, since YAML reads it as an alias, an anchor or a tag; 0.5.1 read it as text. A YAML block scalar header
    such as `>` says to write Lima's `|`, with `^^` to join lines.
  - `key: # note` is a key whose block follows on the lines below it.
- Markanto 0.3.0 reads the content:
  - A nested list may stand two spaces in, on its parent's content column or four spaces in; two or more spaces after a
    list marker open an item; a block after a blank line stays in the item it is indented under.
  - A paragraph line over `---` is an error, "setext heading not permitted", as one over `===` has been: a heading is
    written with `#`, and a thematic break needs a blank line before it.
  - New hints, which leave the build green: tag-like text such as `<br>`, a line without `>` right after a quote, a
    paragraph that begins with `[label]:`, and a tab in front of a paragraph.

### Fixed

- A `ref` in `sources` of digits only, such as `2867773`, which Lima reads as a number, says to quote it:
  `ref: '2867773'`. Before, the build stopped with the general message for a ref.

## [0.5.1] — 2026-11-11

Corrections to `hadley dev` and its editor, to messages that now say what is wrong, and documentation for comments
behind a web server and for the editor's spelling check.

### Added

- `docs/dev-server.md` says where the editor's spelling check comes from: the browser's dictionary for the page's
  language, which Firefox adds as an add-on.
- `docs/comments.md` says how a web server passes the comments to its instance, how a second site on the same server
  runs its own, and what a theme other than hems and punch needs for comments.

### Fixed

- A front matter Lima cannot read fails the page for that alone; hadley no longer adds "has no title", or a missing
  required field, for the fields it could not read.
- A date field with a space before its time (`publishFrom: 2026-11-10 09:00`) says how to write it:
  `2026-11-10T09:00`.
- An autolink on the site's own origin is refused with how to write it as a checked link, no longer as "not an
  absolute URL".
- `hadley dev` no longer shows the comments service's ordinary lines, its start line among them, in red as if they
  were errors.
- In a terminal that reports no width (0 columns), a build no longer stops with "String.prototype.repeat argument
  must be greater than or equal to 0".
- hems and punch load Pagefind by a name Vite does not resolve: `hadley dev` writes the search index after the pages,
  and a page served in between failed with "Failed to resolve import "/pagefind/pagefind.js"", with Vite's overlay over
  it, which kept every click, the editor's too, from the page.
- The editor's front matter no longer marks a partial reference such as `$(persons/mko)` as unresolved: it names a
  file only the dev server knows. The browser checks the rest of the front matter as before; the build checks the
  reference.

## [0.5.0] — 2026-11-11

A new site can start as a git repository, the preview of `hadley deploy` stays apart from the site to upload, a page
names its Markdown twin, and the documentation was checked against the code.

### Added

- `hadley init` writes a `.gitignore`, which keeps `.hadley/` out of git with the secrets of the local comments
  service, and a `.gitattributes`, which checks text out with `\n`. `--git` makes the new site a git repository, with
  the site as its first commit ([docs/init.md](docs/init.md)).
- hems and punch name a page's Markdown twin in its head (`<link rel="alternate" type="text/markdown">`), for an agent
  that reads the HTML page rather than `llms.txt`.

### Changed

- `hadley deploy` without `--build` builds its preview into `.hadley/preview/`, so that `.hadley/publish/` only ever
  holds the site to upload, never one whose comments go to the local service ([docs/deploy.md](docs/deploy.md)).
- Notes of one day are listed by their time, where their `publishFrom` gives one, before those that give none; then by
  id as before ([docs/themes.md](docs/themes.md), "Notes").

### Security

- The comments service is built with Go 1.27.4, whose `net/http` no longer crashes an HTTP/1 server through a race in
  `MaxBytesReader` (GO-2026-6859).

### Fixed

- The documentation, after a review against the code: `dev.https` does not exist; comments on another device need
  HTTPS; `llms.txt` lists the default language; `linktext`, notes, a page's file name and the site's languages as the
  code has them; what to back up.
- Code and math blocks in a list item keep the indentation of their content, also without a blank line before them,
  and a nested list on its parent's content column, such as three spaces under `1. `, is read instead of refused
  (Markanto 0.2.3).

## [0.4.0] — 2026-11-10

A guide for the agent in every new site, a note template in hems and punch, and a site's own light or dark kept.

### Added

- `hadley init` writes `AGENTS.md`, notes for a coding agent working in the site: its folders, its commands and which
  documentation to read for what. `CLAUDE.md` beside it imports them for Claude Code; Codex and the agent of the
  editor's chat read `AGENTS.md` itself ([docs/init.md](docs/init.md)).
- Deploying to Apache web hosting with a `.htaccess`: the same headers, Content Security Policy and error pages as with
  Caddy ([docs/deploy.md](docs/deploy.md), "Apache").

### Fixed

- hems and punch build a note: each has a note template, with the note's kind and date and the address it points to.
  Before, a note stopped the build.
- hems and punch keep the site's own light or dark when they show no button for it: a choice the reader's browser kept
  from before no longer overrides it.
- The HTML has no space hadley made up where wrapped text runs straight into an inline element, such as a link after a
  word (quad 0.1.5).

## [0.3.0] — 2026-11-10

The chat with an agent beside the page, versions with undo and redo, a block editor rebuilt in TypeScript that brings
the page up to date in place, and the comments service fetched on request, on Windows too.

### Added

- The chat: with `chat: true` beside `editor: true` under `dev:` in `config.lima`, a panel beside the page in which you
  talk to an agent on this machine: Claude Code or Codex, which the dev server starts and stops itself, or a Claude
  Code session that connects through `hadley channel`. What an agent the dev server started would write, run or reach
  on the network waits for Allow or Deny in the panel; the chat answers only the browser that holds the site's key,
  which `hadley dev` prints as a link (docs/dev-server.md, "Chat"). Starting an agent is experimental.
- Rewrite: an open block's Rewrite drawer asks the agent to rewrite the block or the text selected in it, a way chosen
  (Clearer, Shorter, …) or by an instruction; the proposal takes the place of the text in the field, Take back or
  Ctrl+Z undoes it, and only saving writes it.
- Versions: the editor keeps every version of a page's Markdown, whoever wrote it, in `.hadley/history/` of the site.
  Versions in its control lists them by day, shows what restoring one would change, word by word, and keeps, restores
  or deletes them; Undo and Redo, or Ctrl+Z and Ctrl+Shift+Z or Ctrl+Y, move the page among them, and make no version
  (docs/dev-server.md, "Versions").
- Up to date in place: after a change to the Markdown of pages alone, each open page replaces only what differs instead
  of reloading; a theme's script hears of new blocks by `hadley:content-updated` (docs/dev-server.md, "Up to date in
  place"; docs/themes.md, "Editor").
- The editor edits a page's title and subtitle where the theme marks them (docs/themes.md, "Editor"), and a badge above
  the title opens its front matter, whose keys, comments and errors Lima marks as it is typed.
- The block menu adds a new block below. Under Files the page's bundle waits: a click puts a file in at
  the caret, a picture shows larger as the pointer rests on it, and a file can be taken away into `.hadley/trash/` of
  the site. A PNG or JPEG dropped on the field or pasted into it is added to the bundle, after a question for its name.
- `<m data-exif=keep>` around a picture publishes its EXIF and location as they are (docs/content.md, "Pictures").
- `hadley dev` says, in the editor and in the terminal, when hadley's own code changed since it started.
- `hadley dev` offers to download the comments service: with `comments.enabled` and no `hadley-forms`, it asks in
  the terminal and fetches the program of its own release, checked against `SHA256SUMS`, into hadley's own directory,
  not the PATH; `hadley comments install` does the same without asking (docs/dev-server.md, "Comments").
- The comments service runs on Windows, for `hadley dev`; a release has it as
  `hadley-forms-<version>-windows-<arch>.zip`.
- An article or essay without a description says so: the build warns of a published one, and the editor's front
  matter badge shows a dot while it is written.

### Changed

- The block editor is rebuilt in TypeScript, the chat a part of it, loaded only where it is on. Its control at the
  bottom right holds edit mode, Versions, Undo and Redo, the chat and the language, and steps back out of edit mode;
  one card is open at a time.
- The editor speaks the first of the browser's languages it knows, German or English, no longer the page's; its control
  shows which, and its menu keeps another for the site.
- Editing: in edit mode a double click opens a block, the cursor where the pointer was; Ctrl+Enter or Ctrl+S saves it,
  Enter stays a new line, and a link in a block leads away only with Ctrl or Cmd. The field folds Files and Rewrite into
  drawers; Save is on only where the text changed, and Cancel or Escape asks first where it did. A field being saved
  stays, locked, until the page shows its block.
- A block is deleted, moved or merged without a question; a note offers to undo it.
- The starters' `config.lima` holds the lines that turn comments on, and Getting started says how to try them.
- Pictures no longer say where they were taken: those made in widths keep their colour profile, their XMP and the artist
  and copyright of their EXIF, but no other EXIF (location, camera, serial number); the XMP loses its location, as a
  position or a place by name, and a photo stands upright. A JPEG or PNG copied as it is loses the same, its IPTC its
  places by name, but keeps its pixels and its orientation; another picture with EXIF or a location, a WebP or AVIF say,
  fails the build. The build log says how many pictures lost their location, and the next build makes every image again.
- A dev build warns of the text of a draft or a seed that the parser could not read, as it may be missing from the
  page.
- A build's header names its site, by the host of the origin in `config.lima`.
- Lima 0.8.1 and Markanto 0.2.2.

### Fixed

- hems: the home page's large title is its `<h1>`; the page had none.
- A page with a container name the parser refuses, such as `::: A|B`, hung `hadley dev` and every build (Markanto
  0.2.2); its text now stays, in the error block.
- The editor saves a block with one blank line between its parts: Enter pressed for a new paragraph left two.
- `hadley dev`: a page asked for while a rebuild is due waits for it, where a reload in that moment, after a file
  changed under the editor, showed the page as it was; and a page opened after a rebuild while none was open no longer
  loads twice.
- `hadley dev` no longer waits for a start of Vite that hangs: after 15 s it goes on where the port answers, and
  starts Vite again where it does not, once (docs/dev-server.md). It hung, rarely, in the CI on Linux, macOS and
  Windows.

### Security

- The editor's and the chat's requests are answered only on this machine, never through a proxy or tunnel, even one
  that rewrites the Host: a request with a header a proxy adds (`Forwarded`, `X-Forwarded-For`, `Via`, …) is refused.
  The site's pages still show through a tunnel.

## [0.2.0] — 2026-11-05

The second release: notes, drawings and og images that fit every site, a search index for each language, and the first
review by a native speaker.

### Added

- `robots.txt`: hadley writes it with the sitemap line, unless the site or theme has its own; `robots: signal:` in
  `config.lima` adds a `Content-Signal` line, off until set.
- Drawings: `<m data-svg=inline>` writes an SVG of the bundle into the page, checked against a list of what a drawing
  may hold, so that the theme can colour it; a `.narrow.svg` beside it is the drawing for a narrow screen, and a click
  enlarges it on a wide one (docs/content.md, "Drawings"). hems and punch colour a drawing by class, in both schemes,
  and label its button in all their languages.
- Notes: a short, dated page of its own under `notes/`, built like any page; templates list them as `noteList`, and
  `link` is a field of every page (docs/content.md, "Notes").
- og images: `ogPosition` in a page's front matter says where its og image cuts the picture, and `og:image: false`
  makes one without a picture, its title on `--og-background`.
- og images: `--og-tilt` turns the claim of `og-default.jpg`; a theme can give a cover style a colour matrix,
  `--cover-<style>`, which its templates read as `coverMatrix` and the og image uses as well (docs/themes.md,
  "Covers"); a site without a logo has its title in them.
- Templates read the AI tool a cover's metadata names as `coverAiTool`, and every page the listed articles as
  `articleList`.
- The dev server shows the Markdown twin of a page that is not published yet, such as a draft.

### Changed

- Search: an index for each language, with its word forms, now that Pagefind keeps umlauts; Pagefind 1.6.0. hems and
  punch leave out results that do not fit the words asked for.
- The output of the CLI: calmer colours, one mark for each step (◉ done, ○ running, ✕ failed, ! warnings), and a
  narrow layout that fits a phone.
- og images: an opaque picture fills the image, and a transparent one lies whole on `--og-background`.
  `og-default.jpg` is set straight and without a line under its claim: `--og-accent` is no longer required, and draws
  that line where a theme sets it. A long claim is broken into two lines.
- JSON-LD: an article names its author, else the site's owner, and its image the creator its metadata names.
- hems and punch: [@mrCabez](https://github.com/mrCabez) reviewed the Italian texts as a native speaker
  ([#6](https://github.com/mkorun/hadley/pull/6)), and what the review found in the header and the starter is fixed in
  every language. The label of an AI-generated cover is one text, `image.aiCover`, in place of `image.coverLabel` and
  `image.aiGenerated` side by side; a site's own copy of a theme is not changed.
- hems and punch say "Built with hadley" in every language. `hadley init` writes the year it runs in as `site.since`,
  and a span of copyright years takes an en dash.

### Fixed

- Texts of an image's metadata showed a character reference as written, such as `&#39;` for an apostrophe.

### Known limits

- The hang at the start of Vite in `hadley dev` was seen once on macOS (Intel) in the CI too, not only on Linux. Its
  cause is still not known: start it again.

## [0.1.0] — 2026-11-01

The first release of hadley: what the previews below brought, with nothing new since the last of them.

### Known limits

- The programs are not signed: Windows warns about one from a browser, and macOS about one that does not come through
  `install.sh`.
- Search in Chinese and Japanese is weaker in a program than with the npm package.
- The comments service, `hadley-forms`, comes for Linux and macOS; on Windows it runs only in WSL.

## [0.1.0-rc.4] — 2026-10-31

The fourth preview: the first release `hadley upgrade` can reach, to try it before 0.1.0.

### Changed

- `hadley upgrade` leaves a program winget installed to winget, and names the command.
- `hadley dev` says to start it again when Vite has not started after 15 s.

### Fixed

- `dev.open` ended the program it started after 10 s, a browser too. The program now outlives hadley.

### Known limits of the preview

- `hadley dev` has hung three times at the start of Vite, so far only on the Linux machines of the CI, and never on a
  second try. Its cause is not known: start it again.

## [0.1.0-rc.3] — 2026-10-31

The third preview: what security reviews of hadley and its four libraries found, and `hadley upgrade`. A program of
0.1.0-rc.2 cannot replace itself yet: install this one the way you installed that one.

### Security

- Markanto 0.2.1: a line of forty open brackets in a page kept a build from ever ending.
- A page cannot nest deeper than 128 levels: a list of 450 levels took 660 MB to parse, from a page of 200 KB.
- Content cannot set `data-pagefind-*`, which would change what the site's search shows and filters.
- Lima 0.7.1: a few KB of references in a page's front matter could fill the memory of a build before a limit stopped
  them. An invisible space after a date no longer moves the day.
- galley 0.3.4: a value of a page could pass the check of URL attributes (`G5001`) with characters the render removed
  afterwards, and write `href="javascript:…"` into a published page, through the themes hems and punch among others.
  A site's Content Security Policy held the script off. Update if you publish pages others wrote.
- The comments tool checks `comments.sort` like every template of the build: `{@raw}` of what a visitor wrote stops it.

### Added

- `hadley upgrade` replaces the program with the latest release (docs/cli.md).

### Changed

- A dev build writes `site.json` to `.hadley/`: in the output it was served with `--host`, to every device.
- `hadley dev` says which step it waits at when Vite has not started after 15 s.

### Fixed

- A date in quotes is read only in ISO form: `"01.03.2030"` was read by the host, and could publish a page two months
  early. It is now a problem of the page.
- A content `data-*link` attribute is read as a destination, like `data-*href`, `data-*src` and `data-*url`: a script
  URL is refused there too.
- The comments tool refuses a language that is no name of a folder, keeps a header of the mail to one line, and writes
  the text for `$EDITOR` in a directory of the user's own.
- The comments service of `hadley dev` does not inherit `SITE_META` or `NTFY_*`, so it notifies no one of a test.
- `hadley dev` on Windows served no file of a site below a short name (`C:\Users\RUNNER~1`), and built again after
  the first build, for the files that build had read.

## [0.1.0-rc.2] — 2026-10-31

The second preview: hadley now needs nothing else installed, and passes its tests on Windows.

### Added

- CI on Linux, macOS and Windows; each must pass. On Windows the gate leaves out the comments service's contract
  tests and its Go tests of file modes and open files: the service does not start there (docs/platforms.md).
- A release workflow: the gate, the comments service and the package, each release approved by hand and published with
  a provenance attestation.
- A program for Linux, macOS and Windows that needs nothing else installed, and `install.sh` for Linux and macOS
  (docs/getting-started.md).

### Fixed

- **Security, Windows:** a page of another repository (`sources`) could link a picture whose name held backslashes
  (`..\..\x.png`), and the build wrote that file of the repository outside the site. A link with a backslash in its
  path is now a problem of the page.
- A build stopped when the theme was reached through a symbolic link.
- `hadley dev` erased the terminal's history on Bun. It leaves the terminal as it is when it starts, and clears only
  the screen before a rebuild.
- On Bun on Windows, a theme reached through a junction was published without its files.
- `hadley dev` on Windows copied the theme's files again at every build: a copy there keeps the time of its source.
- `scripts/compare-builds.ts` named the files of the output with `\` on Windows.

### Known limits of the preview

- The programs are not signed: Windows warns about one from a browser, and macOS about one that does not come through
  `install.sh`.
- Search in Chinese and Japanese is weaker in a program than with the npm package.
- The comments service, `hadley-forms`, comes for Linux and macOS; on Windows it runs only in WSL.

## [0.1.0-rc.1] — 2026-10-31

The first preview of hadley on npm, under the tag `next`, before the first release.

### What hadley does

- **Content** in [Markanto](https://markanto.org), **metadata** in [Lima](https://limaformat.dev) (Core 1.2),
  **templates** in galley, the **HTML** formatted by quad; Vite, sharp, Shiki and Pagefind for the rest.
- **Bundles:** a page is a folder with its text, its pictures and its other languages; **several languages** make one
  site, each page linked to its versions.
- **Front matter in the author's language:** a field may have other names in `config.lima`, in any language and
  gendered (`titel:`, `größe:`, `題名:`, `autor:in:`, `autor*in:`).
- **Two themes** to start from, which become the site's own: hems, for writing, and punch, for a personal site;
  `hadley init` makes a site from either, in the languages it names.
- **Images** in the widths and formats the theme asks for, AI-generated ones labelled from their metadata.
- **A dev server** with live reload and an editor for the page in the browser; **search**, a **feed**, a **sitemap**,
  **og images** and **comments** when the site wants them.
- **Pages from other repositories** (`sources`), read at a commit, with their data for the templates.
- **A maintenance mode** that publishes only the site's 503 page, and error pages every host can show
  (`404.html`).
- **Every page as Markdown** beside `llms.txt`, for language models, when `config.lima` says so (`markdown`).
- **Content is untrusted:** what a page says is written escaped, and cannot make hadley read or write outside the site.

### Known limits of the preview

- Tested on Linux with Node.js 24 and Bun 1.4; Windows and macOS are not tested yet (docs/platforms.md).
- The comments service, `hadley-forms`, comes for Linux and macOS with the GitHub release (docs/comments.md); on
  Windows it runs only in WSL.
- hadley.sh, the website, is under maintenance; the documentation is in `docs/`.
