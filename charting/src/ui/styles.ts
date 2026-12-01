// Scoped styles for the studio. Colours come from the host page's CSS variables
// (the same names exist on brokerlens.in and paper.brokerlens.in), with fallbacks.
const CSS = `
.blc{--blc-bg:var(--bg-raised,#fff);--blc-text:var(--text,#111827);--blc-muted:var(--text-muted,#6b7280);--blc-border:var(--border,#e5e7eb);--blc-accent:var(--accent,#2f4a8f);color:var(--blc-text);font-size:13px}
.blc *{box-sizing:border-box}
.blc-note{margin:0;padding:24px 8px;color:var(--blc-muted);text-align:center}
.blc-hud{display:flex;flex-wrap:wrap;gap:4px 14px;min-height:20px;margin:0 0 8px;color:var(--blc-muted);font-variant-numeric:tabular-nums}
.blc-hud strong{color:var(--blc-text);font-weight:600}
.blc-bars{display:flex;flex-direction:column;gap:6px;margin-bottom:8px}
.blc-row{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
.blc-chips{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.blc-chip{white-space:nowrap;appearance:none;font:inherit;font-size:12px;line-height:1;padding:6px 9px;min-height:28px;border:1px solid var(--blc-border);border-radius:6px;background:transparent;color:var(--blc-muted);cursor:pointer}
.blc-chip:hover:not(:disabled){color:var(--blc-text);border-color:var(--blc-muted)}
.blc-chip[aria-pressed="true"]{background:var(--accent-soft,#eaeefa);border-color:var(--blc-accent);color:var(--accent-text,var(--blc-accent));font-weight:600}
.blc-chip:disabled{opacity:.4;cursor:not-allowed}
.blc-chip:focus-visible,.blc-input:focus-visible{outline:2px solid var(--blc-accent);outline-offset:2px}
.blc-target{display:inline-flex;gap:4px;align-items:center}
.blc-input{font:inherit;font-size:12px;width:104px;min-height:28px;padding:4px 8px;border:1px solid var(--blc-border);border-radius:6px;background:transparent;color:var(--blc-text)}
.blc-canvas{position:relative;width:100%;min-height:200px}
.blc-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.blc-foot{margin:6px 0 0;font-size:12px;color:var(--blc-muted)}
.blc-table{margin-top:8px;color:var(--blc-muted);max-width:100%;overflow-x:auto}
.blc-table summary{cursor:pointer}
.blc-table table{width:100%;min-width:420px;white-space:nowrap;border-collapse:collapse;margin-top:6px;font-variant-numeric:tabular-nums}
.blc-table th,.blc-table td{padding:4px 6px;text-align:right;border-bottom:1px solid var(--blc-border)}
.blc-table th:first-child,.blc-table td:first-child{text-align:left}
.blc-expanded{position:fixed;inset:0;z-index:1000;padding:16px;overflow:auto;background:var(--blc-bg)}
.blc-more{display:inline-flex;gap:6px;align-items:center}
.blc-chip.blc-on{background:var(--accent-soft,#eaeefa);border-color:var(--blc-accent);color:var(--accent-text,var(--blc-accent));font-weight:600}
.blc-badge{font-size:10px;font-weight:600;letter-spacing:.02em;line-height:1;padding:2px 5px;border-radius:4px;background:var(--blc-accent);color:var(--bg-raised,#fff)}
.blc-panel{border:1px solid var(--blc-border);border-radius:8px;padding:10px 12px;margin-top:2px}
.blc-panel-note{margin:0 0 10px;color:var(--blc-muted)}
.blc-link{color:var(--accent-text,var(--blc-accent));font-weight:600;text-decoration:underline;text-underline-offset:2px}
.blc-plist{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px 18px}
.blc-pi{min-width:0}
.blc-pi-name{display:flex;gap:6px;align-items:center;font-weight:600;color:var(--blc-text);cursor:pointer}
.blc-pi-name input{width:16px;height:16px;margin:0;accent-color:var(--blc-accent)}
.blc-pi-name input:disabled{cursor:not-allowed}
.blc-pi-about{margin:2px 0 0 22px;font-size:12px;color:var(--blc-muted)}
.blc-pi-params{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:flex-end;margin:6px 0 0 22px}
.blc-pi-params:empty{display:none}
.blc-pi-field{display:flex;flex-direction:column;gap:2px;font-size:11px;color:var(--blc-muted)}
.blc-pi-field .blc-input{width:72px}
.blc-pi-err{flex-basis:100%;margin:0;font-size:12px;color:var(--down,#c0392b)}
.blc-pi-err:empty{display:none}
@media (max-width:560px){.blc-chip{padding:7px 9px;min-height:32px}.blc-input{width:88px}}
`;

export function injectStyles(): void {
  if (document.getElementById("blc-styles")) return;
  const s = document.createElement("style");
  s.id = "blc-styles";
  s.textContent = CSS;
  document.head.append(s);
}
