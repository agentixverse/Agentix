/* Made by packages/spec/build.ts from schemas/panel.theme.schema.json. Don't edit: run `bun run build` there. */

/**
 * What the app sends a thread panel over its channel when the panel is ready and whenever the theme changes (reference/threads/panels, Theme).
 */
export interface PanelTheme {
  type: "theme";
  theme: {
    /**
     * What the app shows now. On System, what the system resolved to.
     */
    mode: "light" | "dark";
    /**
     * What you chose.
     */
    preference: "light" | "dark" | "system";
    /**
     * The app's colours and type, by name. Each becomes --agx-<name> on the panel's <html>.
     */
    tokens: {
      [k: string]: string;
    };
  };
}
