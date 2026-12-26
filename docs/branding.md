# Site Branding

Administrators can replace the site title, tagline, logo, accent color, and background for all users. Without a branding file, TsuteFumi keeps its default look.

## Setup

Create `branding.json` next to the providers file (`./branding.json`, or `./config/branding.json` with `compose.yml`), and put the images in the same directory. Set `BRANDING_FILE` to use another path.

```text
config/
├── providers.json
├── branding.json
├── logo.svg
└── background.webp
```

```json
{
  "title": {
    "en": "Example Translate",
    "ja": "社内翻訳"
  },
  "tagline": {
    "en": "Team translation workspace",
    "ja": "部門の翻訳ワークスペース"
  },
  "logo": "logo.svg",
  "theme": {
    "color": "#2563eb",
    "background": {
      "light": "background.webp"
    }
  }
}
```

The server reads the file and the images again when they change; users see the result after reloading the page. The files must be readable by the server process (the `node` user in the container image).

### Sample

A working sample with a logo and backgrounds is in [`examples/branding/`](../examples/branding/). Copy it and edit the files (`-n` keeps files that already exist):

```bash
cp -n examples/branding/* config/
```

To look at the sample without copying it, start the development server and open `http://localhost:5173`:

```bash
BRANDING_FILE=examples/branding/branding.json npm run dev
```

## Fields

Every field is optional, and an omitted field keeps the default.

| Field                    | Description                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `title`                  | Name in the header and the browser tab (up to 60 characters)                                                    |
| `tagline`                | Text below the title on wide screens (up to 120 characters). An empty text hides it                             |
| `logo`                   | Image for the header and the browser tab icon (up to 1 MB). A PNG file is also used as the iOS home screen icon |
| `theme.color`            | Accent color as `#rrggbb`                                                                                       |
| `theme.background.light` | Background image in light mode (up to 5 MB)                                                                     |
| `theme.background.dark`  | Background image in dark mode (up to 5 MB)                                                                      |

`title` and `tagline` take one text for every display language (`"title": "Example Translate"`), or an object by language code (`en`, `ja`). A display language without its own text uses the English one, or else the first one given.

Images are SVG, PNG, WebP, or JPEG files in the directory of the branding file or below it. The logo is shown 28 pixels high, with its width following the image up to 160 pixels (80 pixels on small screens).

## Accent color

TsuteFumi derives all light and dark shades from `theme.color`. Each shade takes the hue of that color and the brightness of the default shade it replaces, so text stays as readable as with the default color. Buttons can therefore look lighter or darker than the exact color. Errors and destructive actions stay red, so a red accent makes them harder to tell apart.

## Background

| `theme.color` | Image for the current mode | Background                          |
| ------------- | -------------------------- | ----------------------------------- |
| Not set       | Not set                    | Washi paper with green watercolor   |
| Set           | Not set                    | Washi paper only                    |
| Any           | Set                        | The image, scaled to cover the page |

When only one mode has an image, the other mode shows washi paper only. Choose a low-contrast image, because the panels over it are slightly transparent.

## Validation

- An invalid field or an unusable image is ignored with a `branding.config_warning` log entry, and the other fields still apply.
- While the file is not valid JSON, the last valid version stays in use.
- Custom CSS and HTML are not supported.
- The images are served without authentication by TsuteFumi, like the rest of the frontend.
- The footer keeps the "Powered by TsuteFumi" link and the version.
