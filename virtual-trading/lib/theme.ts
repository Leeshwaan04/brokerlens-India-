// Light/dark theme, shared by app/layout.tsx (server) and components/ThemeToggle.tsx.
//
// Same key and attribute as www.brokerlens.in (site/assets/js/theme-init.js): a
// saved "light" or "dark" lives in localStorage as "bl-theme" and is set as
// data-theme on <html>; with nothing saved, the device setting decides
// (app/globals.css). THEME_INIT_SCRIPT runs in <head> before the first paint,
// so a saved choice never flashes the other theme.
export const THEME_STORAGE_KEY = "bl-theme";

export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

// Browser chrome (address bar) colour per theme, the --bg of each palette.
export const THEME_CHROME = { light: "#fbfbfa", dark: "#131316" } as const;

export type Theme = keyof typeof THEME_CHROME;
