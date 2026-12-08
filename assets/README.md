# Assets

| File | Purpose |
| --- | --- |
| `banner.png` | README and package banner (1024×256). |
| `icon.png` | Mascot icon used by the banner generator (512×512), cropped from the original banner. |
| `banner-cartoon.png` | The original illustrated banner, kept for reference. |

## Regenerate the banner

The banner is generated with [banner-maker](https://github.com/obarlik/banner-maker).
The Python tool is not vendored here; the script clones it into a temporary
directory and runs it with `uvx`.

```bash
bun run banner
```

Or run the command by hand:

```bash
git clone https://github.com/obarlik/banner-maker /tmp/banner-maker
cd /tmp/banner-maker

uvx --from /tmp/banner-maker banner-maker \
  --title "PgBuddy" \
  --subtitle "Type-safe PostgreSQL queries for postgres.js, built on your Zod schemas." \
  --icon /path/to/pgbuddy/assets/icon.png \
  --bg "#0f172a:#1e3a8a:diagonal" \
  --text "#f8fafc" \
  --accent "#fbbf24" \
  --pattern "dots:white:12" \
  --rounded "24" \
  --output /path/to/pgbuddy/assets/banner.png
```

Requirements: `git`, [uv](https://docs.astral.sh/uv/), and Python 3.8+.

The README uses an absolute raw GitHub URL so the image also renders on npm,
where the `assets/` directory is not part of the package tarball.
