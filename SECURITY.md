# Security Policy

## Supported versions

YaJob has not had a stable release yet. Security fixes are applied to the `main` branch only.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/KJulo/yajob/security/advisories/new).
Include:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept
- The affected version or commit

You can expect an acknowledgement within 7 days. Once the issue is confirmed, a fix will be
prepared and you will be credited in the advisory unless you prefer otherwise.

## Scope

YaJob is self-hosted and single-user, and it listens on `127.0.0.1` by default. Issues that matter
most are those affecting instances exposed to a network (for example through device pairing),
the handling of stored data, and the job sources' network requests.
