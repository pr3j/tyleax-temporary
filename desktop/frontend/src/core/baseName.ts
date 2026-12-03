/** The last part of a file path. Handles both Windows (`C:\Fonts\a.ttf`) and Unix (`/Users/me/a.ttf`) separators -
 * splitting on "/" alone shows the whole path on Windows. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}
