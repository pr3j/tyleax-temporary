import json
import os

THEMES_DIR = r"D:\Projects\CoddedProgramsProjects\Rust\Tyleax2026jul26\Tyleax2026jul26\Themes"
OUTPUT_DIR = r"D:\Projects\CoddedProgramsProjects\Rust\Tyleax2026jul26\Tyleax2026jul26\frontend\src\assets\themes"

def clean_color(c):
    if isinstance(c, str) and len(c) == 9 and c.startswith("#"):
        return c[:7]
    return c

def convert_theme(vscode_theme, filename):
    colors = vscode_theme.get("colors", {})
    mode = vscode_theme.get("type", "dark")
    
    # Get name from theme or derive from filename
    name = vscode_theme.get("name", "")
    if not name or name == "Unknown" or not name.strip():
        # Derive from filename: "ember-dark.json" -> "Ember Dark"
        stem = filename.replace(".json", "")
        name = stem.replace("-", " ").title()
    
    # Get author
    author = vscode_theme.get("author", "")
    if not author or author == "Unknown":
        author = "Imported"
    
    base = colors.get("editor.background", colors.get("workbench.background", "#1a1a1a"))
    surface = colors.get("sideBar.background", colors.get("panel.background", base))
    elevated = colors.get("editorWidget.background", colors.get("hover.background", surface))
    hairline = colors.get("panel.border", colors.get("sideBar.border", colors.get("editorGroup.border", "#333333")))
    ink = colors.get("editor.foreground", colors.get("foreground", "#e0e0e0"))
    ink_muted = colors.get("descriptionForeground", colors.get("disabledForeground", "#888888"))
    accent = colors.get("focusBorder", colors.get("button.background", colors.get("activityBar.foreground", "#c9a227")))
    accent_soft = colors.get("button.hoverBackground", accent)
    success = colors.get("gitDecoration.addedResourceForeground", colors.get("terminal.ansiGreen", "#4caf7d"))
    warning = colors.get("editorWarning.foreground", colors.get("terminal.ansiYellow", "#d9a441"))
    danger = colors.get("editorError.foreground", colors.get("terminal.ansiRed", "#e0645a"))
    info = colors.get("editorInfo.foreground", colors.get("terminal.ansiBlue", "#5b9bd5"))
    
    theme_id = f"imported-{filename.replace('.json', '')}"
    
    tyleax_theme = {
        "id": theme_id,
        "name": name,
        "author": author,
        "mode": mode,
        "colors": {
            "base": clean_color(base),
            "surface": clean_color(surface),
            "elevated": clean_color(elevated),
            "hairline": clean_color(hairline),
            "ink": clean_color(ink),
            "inkMuted": clean_color(ink_muted),
            "accent": clean_color(accent),
            "accentSoft": clean_color(accent_soft),
            "success": clean_color(success),
            "warning": clean_color(warning),
            "danger": clean_color(danger),
            "info": clean_color(info),
        }
    }
    return tyleax_theme

# Process all theme files
all_themes = []
for filename in sorted(os.listdir(THEMES_DIR)):
    if filename.endswith(".json"):
        filepath = os.path.join(THEMES_DIR, filename)
        try:
            with open(filepath, 'r', encoding='utf-8') as f:
                vscode_theme = json.load(f)
            tyleax_theme = convert_theme(vscode_theme, filename)
            all_themes.append(tyleax_theme)
        except Exception as e:
            print(f"Error processing {filename}: {e}")

# Save as a single JSON file
output_path = os.path.join(OUTPUT_DIR, "imported-themes.json")
with open(output_path, 'w', encoding='utf-8') as f:
    json.dump(all_themes, f, indent=2)

print(f"Converted {len(all_themes)} themes")
for t in all_themes:
    print(f"  {t['id']}: {t['name']} ({t['mode']})")