import type { Child } from "hono/jsx";
import { NAJM_STAR } from "./brand";
import { CODE_BY_ID } from "../rulebook";

const css = `
:root{
  --bg:#050912;--bg-2:#080e1b;--card:#0c1322;--card-2:#111a2d;--line:#1c2740;--line-2:#2a3756;
  --ink:#eef2f8;--soft:#b4bece;--muted:#8c98ad;
  --brand:#2dbe95;--brand-2:#2b7cd3;--brand-ink:#5fd3b0;--on-brand:#04110c;--grad:linear-gradient(90deg,#2dbe95,#2b7cd3);
  --halal:#43d1a6;--halal-bg:rgba(45,190,149,.14);--halal-line:rgba(45,190,149,.4);
  --doubt:#f0c46e;--doubt-bg:rgba(232,176,74,.14);--doubt-line:rgba(232,176,74,.4);
  --haram:#f48b97;--haram-bg:rgba(240,107,122,.14);--haram-line:rgba(240,107,122,.4);
  --check:#8ab4ff;--check-bg:rgba(110,160,255,.14);
  --q:#f0c46e;--q-bg:rgba(232,176,74,.10);--chg:#6fa8ff;--chg-bg:rgba(43,124,211,.12);--ok:#43d1a6;--ok-bg:rgba(45,190,149,.10);
  --ret:#a3aec2;--ret-bg:rgba(140,152,173,.10);--lib:#b49cff;--lib-bg:rgba(150,120,255,.10);--brief:#5fd3b0;--brief-bg:rgba(45,190,149,.07);
  --shadow:0 18px 50px rgba(0,0,0,.35);--sky:radial-gradient(1px 1px at 12% 30%,#ffffff55 50%,transparent 51%),radial-gradient(1px 1px at 38% 70%,#ffffff40 50%,transparent 51%),radial-gradient(1.5px 1.5px at 66% 22%,#ffffff60 50%,transparent 51%),radial-gradient(1px 1px at 84% 64%,#ffffff40 50%,transparent 51%),radial-gradient(1px 1px at 92% 18%,#ffffff50 50%,transparent 51%)
}
:root[data-theme=light]{
  --bg:#f6f8fb;--bg-2:#eef2f7;--card:#ffffff;--card-2:#f1f4f9;--line:#dde3ed;--line-2:#c6cfdd;
  --ink:#0c1426;--soft:#3b475c;--muted:#5b677c;
  --brand:#0e8a66;--brand-2:#1f63b5;--brand-ink:#0b7656;--on-brand:#fff;--grad:linear-gradient(90deg,#0e8a66,#1f63b5);
  --halal:#0b7a59;--halal-bg:rgba(14,138,102,.10);--halal-line:rgba(14,138,102,.35);
  --doubt:#94600a;--doubt-bg:rgba(232,176,74,.16);--doubt-line:rgba(180,120,20,.35);
  --haram:#c03246;--haram-bg:rgba(240,107,122,.13);--haram-line:rgba(192,50,70,.3);
  --check:#1f4fb5;--check-bg:rgba(31,99,181,.10);
  --q:#a8670a;--q-bg:#fff7e8;--chg:#1f63b5;--chg-bg:#eef4fd;--ok:#0b7a59;--ok-bg:#ecf8f3;--ret:#475569;--ret-bg:#f1f5f9;--lib:#5b3fd1;--lib-bg:#f1eeff;--brief:#0b7656;--brief-bg:#f0faf6;
  --shadow:0 8px 28px rgba(16,24,40,.08);--sky:none
}
*{box-sizing:border-box}
body{font-family:Outfit,ui-sans-serif,system-ui,Verdana,sans-serif;font-size:12pt;margin:0;color:var(--ink);background:var(--bg);line-height:1.55}
a{color:var(--brand-ink)}
.topline{height:4px;background:var(--grad)}
header{background:var(--bg-2);background-image:var(--sky);border-bottom:1px solid var(--line);margin-bottom:8px}
header .bar{max-width:1160px;margin:0 auto;padding:14px 24px;display:flex;align-items:center;gap:24px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:12px;font-weight:700;font-size:14pt;color:var(--ink);text-decoration:none;letter-spacing:.2px}
.brand .logo{width:38px;height:38px;display:block}
.brand small{display:block;font-weight:500;font-size:10pt;background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}
nav{display:flex;gap:8px;flex-wrap:wrap;margin-left:auto;align-items:center}
nav a{color:var(--soft);text-decoration:none;padding:8px 16px;border-radius:999px;border:1px solid var(--line);background:var(--card);font-weight:600;font-size:11pt}
nav a:hover{border-color:var(--brand);color:var(--ink)}
nav a.on{background:var(--grad);border-color:transparent;color:#fff}
#theme-toggle{font:inherit;font-size:11pt;padding:8px 12px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--soft);cursor:pointer}
main{max-width:1160px;margin:0 auto;padding:16px 24px 56px}
h1{font-size:22pt;margin:8px 0 16px;font-weight:700}h2{font-size:15pt;margin:0;font-weight:600}h3{font-size:13pt;margin:14px 0 4px;font-weight:600}
.back{display:inline-flex;align-items:center;gap:6px;margin-bottom:12px;text-decoration:none;font-weight:600;font-size:11pt;padding:6px 14px;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--soft)}
.health{--hc:var(--ok);--hb:var(--ok-bg);background:var(--hb);border:1px solid var(--line);border-left:5px solid var(--hc);border-radius:14px;padding:12px 18px;margin:4px 0 18px}
.health.h-amber{--hc:var(--doubt);--hb:var(--doubt-bg)}.health.h-red{--hc:var(--haram);--hb:var(--haram-bg)}
.health-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.health-head form{margin:0 0 0 auto}
.health .dot{display:inline-block;width:11px;height:11px;border-radius:50%;background:var(--hc);flex:none;margin-right:8px;vertical-align:middle}
.health-line{margin:6px 0 0}.health-lines{list-style:none;padding:0;margin:8px 0 0}.health-lines li{margin:4px 0}
.health-lines li.h-green{--hc:var(--ok)}.health-lines li.h-amber{--hc:var(--doubt)}.health-lines li.h-red{--hc:var(--haram)}
.health details{margin-top:6px;font-size:11pt}.health summary{cursor:pointer;color:var(--muted)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin:4px 0 24px}
.tile{position:relative;display:block;text-decoration:none;color:var(--ink);background:var(--card);border-radius:16px;padding:18px 20px;border:1px solid var(--line);overflow:hidden;box-shadow:var(--shadow)}
.tile::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--c,var(--grad))}
.tile::after{content:"";position:absolute;right:-30px;top:-30px;width:110px;height:110px;border-radius:50%;background:var(--c,#2dbe95);opacity:.10}
.tile b{display:block;font-size:28pt;line-height:1.05;color:var(--c,var(--ink));font-weight:700}.tile span{color:var(--muted);font-size:11pt}
.tile:hover{border-color:var(--line-2)}
.section{background:var(--card);border-radius:18px;border:1px solid var(--line);margin:0 0 22px;overflow:hidden;box-shadow:var(--shadow)}
.section .head{display:flex;align-items:center;gap:12px;padding:14px 20px;background:linear-gradient(90deg,var(--sbg,transparent),transparent 80%);border-bottom:1px solid var(--line);border-left:5px solid var(--sc,var(--line-2))}
.section .head .num{width:30px;height:30px;border-radius:50%;background:var(--sc);color:var(--on-brand);display:grid;place-items:center;font-weight:700;font-size:11pt;flex:none}
.section .head h2{color:var(--sc)}
.section .head .count{margin-left:auto;background:var(--sbg);border:1px solid var(--sc);border-radius:999px;padding:2px 12px;font-weight:700;color:var(--sc)}
.section .body{padding:16px 20px}
.section .body .hint{color:var(--muted);margin:0 0 12px;font-size:11pt}
.s-q{--sc:var(--q);--sbg:var(--q-bg)}.s-chg{--sc:var(--chg);--sbg:var(--chg-bg)}.s-ok{--sc:var(--ok);--sbg:var(--ok-bg)}
.s-ret{--sc:var(--ret);--sbg:var(--ret-bg)}.s-lib{--sc:var(--lib);--sbg:var(--lib-bg)}.s-main{--sc:var(--brand-ink);--sbg:var(--ok-bg)}.s-brief{--sc:var(--brief);--sbg:var(--brief-bg)}
.card{background:var(--card-2);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:12px 0}
.qcard{border-left:4px solid var(--q)}
.qcard .who{font-weight:700;margin:0 0 4px}.qcard .ask{font-size:12.5pt;margin:0 0 6px}
.qcard .ctx{color:var(--soft);font-size:11pt;margin:0 0 10px}.qcard .ctx p{margin:0 0 6px}.qcard .ctx ul{margin:0 0 8px;padding-left:20px}.qcard .ctx .lbl{font-weight:700;color:var(--ink);margin:8px 0 2px}
.inshort{font-size:12.5pt;line-height:1.65;margin:14px 0 8px;padding:14px 16px;border-radius:12px;background:var(--card-2);border:1px solid var(--line)}
.meta{color:var(--muted);font-size:10.5pt;margin:6px 0 0}
.briefing p,.briefing li{font-size:12pt;line-height:1.7;color:var(--soft)}.briefing h3{color:var(--ink)}.briefing ul{padding-left:22px;margin:4px 0}.briefing h3:first-child{margin-top:0}
.ans{display:inline-block;padding:2px 10px;border-radius:999px;font-weight:700;font-size:10pt;white-space:nowrap}
.ans-yes{color:var(--doubt);background:var(--doubt-bg);border:1px solid var(--doubt-line)}
.ans-no{color:var(--halal);background:var(--halal-bg);border:1px solid var(--halal-line)}
.ans-not_found{color:var(--muted);background:var(--card-2);border:1px dashed var(--line-2)}
th[data-sortable]{cursor:pointer;user-select:none}th[data-sortable]:hover{color:var(--ink)}th[data-dir=asc]::after{content:" \\25B2";font-size:8pt}th[data-dir=desc]::after{content:" \\25BC";font-size:8pt}
.acts{white-space:nowrap}.acts form.inline{display:inline;margin:0 0 0 6px}
.src{display:inline-block;white-space:nowrap;font-size:10.5pt;font-weight:600;padding:3px 11px;border-radius:999px;border:1px solid var(--line-2);background:var(--card);color:var(--brand-ink);text-decoration:none}.src:hover{border-color:var(--brand);color:var(--ink)}
.rulebox,.own-check{border:1px solid var(--line-2);border-radius:12px;padding:10px 16px;margin:12px 0}.rulebox p,.own-check p{margin:0 0 6px}.rulebox .lbl,.own-check .lbl,.qcard>.lbl{font-weight:700}.rulebox ul{margin:0 0 8px;padding:0;list-style:none}.rulebox li{margin:0 0 6px}
.own-check ul{margin:0;padding:0;list-style:none}.own-check li{display:flex;gap:12px;align-items:baseline;margin:0 0 8px}.own-check li span{color:var(--soft);font-size:11pt}
.answers{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin:0 0 12px}.answer{display:flex;flex-direction:column;border:2px solid var(--line-2);border-radius:14px;padding:14px 16px;background:var(--card)}.answer p{margin:0 0 8px}.answer .an-label{font-weight:700;font-size:12.5pt}.answer button{margin-top:auto}
.an-Halal{border-color:var(--halal)}.an-Doubtful{border-color:var(--doubt)}.an-Haram{border-color:var(--haram)}.an-Check{border-color:var(--check)}.none-fits summary{display:inline-block;cursor:pointer;font-weight:600;padding:8px 16px;border:1px solid var(--line-2);border-radius:10px}
.inbox{display:grid;grid-template-columns:minmax(260px,320px) 1fr;gap:24px;align-items:start}@media(max-width:900px){.inbox{grid-template-columns:1fr}}
.ib-list{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;position:sticky;top:12px}
.ib-sum{display:flex;align-items:center;gap:14px;margin-bottom:12px}.ib-sum b{font-size:16pt;line-height:1.2}
.ib-item{display:flex;align-items:center;gap:12px;min-height:64px;padding:8px 12px;margin:0 0 8px;border-radius:14px;border:2px solid transparent;background:var(--card-2);color:var(--ink);text-decoration:none}
.ib-item:hover{border-color:var(--line-2)}.ib-item.on{border-color:var(--brand);background:var(--bg-2)}.ib-item .t{flex:1;display:flex;flex-direction:column}.ib-item .k{color:var(--soft);font-size:16pt;width:24px;text-align:center}
.coin{flex:none;width:var(--s);height:var(--s);border-radius:50%;display:grid;place-items:center;font-weight:700;letter-spacing:-.02em;border:3px solid var(--check,#8fb8ff);color:var(--ink);background:var(--card)}
.coin.Halal{border-color:var(--halal);background:var(--halal-bg)}.coin.Doubtful{border-color:var(--doubt);background:var(--doubt-bg)}.coin.Haram{border-color:var(--haram);background:var(--haram-bg)}
.ib-way-h{margin:18px 0 8px;font-weight:600;color:var(--soft)}.ib-way{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ib-way a{display:flex;flex-direction:column;padding:10px 12px;border-radius:14px;background:var(--card-2);color:var(--ink);text-decoration:none;border:1px solid var(--line)}.ib-way a b{font-size:18pt;line-height:1}.ib-way a span{color:var(--soft);font-size:10.5pt}
.ib-main{min-width:0}.ib-head{display:flex;flex-wrap:wrap;align-items:center;gap:14px 18px;margin-bottom:8px}.ib-head h2{margin:0;font-size:24pt;line-height:1.1}.grow{flex:1 1 240px}
.ib-ask{font-size:17pt;font-weight:600;line-height:1.3;margin:14px 0 16px}.lead{font-size:13pt}
.ib-compare{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:16px 28px;padding:20px;border-radius:18px;background:var(--card);border:1px solid var(--line);margin:0 0 14px}
.ib-compare>div{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center}.ib-compare .arrow{font-size:28pt;color:var(--soft)}.big-note{font-size:14pt}
.users-read{border-radius:16px;overflow:hidden;border:1px solid var(--line-2);margin:14px 0;background:#fff;color:#0c1426}.ur-head{display:flex;justify-content:space-between;gap:10px;margin:0;padding:10px 16px;color:#fff;background:#46536a}
.u-Halal .ur-head{background:#0b7a59}.u-Doubtful .ur-head{background:#855206}.u-Haram .ur-head{background:#b0293e}.u-Check .ur-head{background:#1f4fb5}.ur-body{padding:12px 16px}.ur-body p{margin:0 0 8px}.users-read .muted{color:#46536a}
.briefing .why{border-left:5px solid var(--brand);background:var(--card-2);border-radius:14px;padding:12px 18px;margin:16px 0}.briefing .why h3{margin:0 0 4px}.briefing .why p{margin:0;color:var(--ink)}.briefing .other{border:1px solid var(--line-2);border-radius:14px;padding:12px 18px;margin:0 0 16px}.briefing .other h3{margin:0 0 4px}.briefing .other p{margin:0}.briefing .tag{display:inline-block;margin-left:8px;padding:2px 10px;border-radius:99px;font-size:10.5pt;font-weight:600;color:var(--halal);border:1px solid var(--halal)}.briefing .serious{border:2px solid var(--doubt)}.briefing .serious .tag{color:var(--doubt);border-color:var(--doubt)}
.briefing .unsure li::marker{color:var(--doubt)}.certainty{display:inline-block;margin:0 0 12px}.rulebox summary{cursor:pointer;font-weight:600}
.ib-panel{border:1px solid var(--line);border-radius:14px;padding:4px 16px;margin:12px 0;background:var(--card)}
.facts{list-style:none;margin:12px 0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}.facts li{display:flex;flex-direction:column;gap:4px;padding:12px 14px;border-radius:14px;background:var(--card);border:1px solid var(--line)}.facts li>span:first-child{color:var(--soft);font-size:10.5pt}
.ib-tokens{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:0 0 12px}.ib-token{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center;padding:16px;border-radius:16px;background:var(--card);border:1px solid var(--line)}
.decide{display:flex;flex-wrap:wrap;gap:12px;margin:18px 0 6px;align-items:flex-start}.decide form{margin:0}
.big-go{width:100%;min-height:56px;border-radius:16px;border:0;background:var(--brand);color:#04110c;font-weight:700;font-size:14pt;cursor:pointer}
[data-theme=light] .big-go{background:var(--brand-ink);color:#fff}
.big-ghost{display:flex;align-items:center;justify-content:center;width:100%;box-sizing:border-box;min-height:56px;border-radius:16px;border:2px solid var(--line-2);background:var(--card);color:var(--ink);font-weight:600;font-size:13pt;cursor:pointer;list-style:none}
details>summary.big-ghost::-webkit-details-marker{display:none}.ib-more{margin:12px 0}.ib-more>summary{cursor:pointer;font-weight:600;padding:8px 0}
nav details.old{position:relative}nav details.old summary{list-style:none;cursor:pointer;color:var(--soft);padding:8px 12px;font-size:11pt}nav details.old summary::-webkit-details-marker{display:none}nav details.old div{position:absolute;right:0;top:44px;z-index:5;display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:14px;background:var(--card);border:1px solid var(--line-2)}
.ib-many{margin:12px 0 0;padding:12px;border-radius:14px;border:1px solid var(--line-2)}.ib-many summary{cursor:pointer;font-weight:600}.ib-many button{width:100%;margin-top:8px}
.ftiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:0 0 12px}.ftile{display:flex;align-items:center;gap:12px;text-align:left;padding:14px 16px;border-radius:18px;border:2px solid transparent;background:var(--card-2);color:var(--ink);font-weight:600;cursor:pointer}
.ftiles.five{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}.ftile.Total{background:var(--card);border-color:var(--line-2)}.ftile.Total.on{border-color:var(--brand)}.ftile.Total b{font-size:26pt}
.ftile.Check{color:var(--check);background:var(--card-2)}.ftile b{display:block;font-size:22pt;line-height:1.05}.ftile .i{font-size:20pt;width:30px;text-align:center}.ftile.on{border-color:var(--brand)}.ftiles.small .ftile{padding:8px 14px}.ftiles.small .ftile b{display:inline;font-size:14pt;margin-right:8px}
#lib-table td{vertical-align:middle}.tk-cols h2,.sys~h2{margin:0 0 12px}
.tk{display:flex;align-items:center;gap:12px}.tk a{font-weight:700;color:var(--ink);text-decoration:none}.tk a:hover{text-decoration:underline}.tk small{display:block;color:var(--soft)}
.stg{display:inline-flex;align-items:center;gap:10px;white-space:nowrap}.stg i{width:64px;height:8px;border-radius:99px;background:linear-gradient(to right,var(--c,var(--brand)) var(--p),var(--line-2) var(--p))}.g-you{--c:var(--doubt);font-weight:700}.g-checker,.g-analyst{--c:var(--check)}
.act-go,.act-open{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:12px;font-weight:700;text-decoration:none}.act-go{background:var(--brand);color:#04110c}.act-open{background:var(--card-2);border:1px solid var(--line-2);color:var(--ink)}[data-theme=light] .act-go{background:var(--brand-ink);color:#fff}
.as-link{display:flex;align-items:center;justify-content:center;text-decoration:none;padding:0 16px;box-sizing:border-box}
.tk-head{display:flex;flex-wrap:wrap;align-items:center;gap:16px 22px;margin:10px 0 22px}.tk-head h2{margin:0;font-size:28pt;line-height:1.05}.tk-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:28px;align-items:start;margin:0 0 22px}.tk-btns{display:flex;flex-wrap:wrap;gap:10px}
.story{list-style:none;margin:0;padding:0}.story li{display:flex;gap:14px;padding:0 0 18px}.story li>div{flex:1;min-width:0}.story p{margin:4px 0 6px;color:var(--soft)}.story time{color:var(--soft);font-size:10.5pt;white-space:nowrap}
.story .i{flex:none;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;font-weight:700;background:var(--card-2);border:2px solid var(--check);color:var(--check)}.k-published .i,.k-checked .i,.k-answer .i{border-color:var(--halal);color:var(--halal)}.k-returned .i,.k-question .i{border-color:var(--doubt);color:var(--doubt)}.k-withdrawn .i{border-color:var(--haram);color:var(--haram)}
.sys{--hc:var(--halal);--hb:var(--halal-bg);display:flex;flex-wrap:wrap;align-items:center;gap:14px 20px;padding:20px 24px;border-radius:20px;background:var(--hb);margin:0 0 20px}.sys.h-amber,.runs .h-amber{--hc:var(--doubt);--hb:var(--doubt-bg)}.sys.h-red,.runs .h-red{--hc:var(--haram);--hb:var(--haram-bg)}.sys h2{margin:0;font-size:22pt}.sys form{margin:0}.sys .i{font-size:26pt;font-weight:700;color:var(--hc);width:56px;height:56px;border-radius:50%;border:3px solid var(--hc);display:grid;place-items:center}
.runs{list-style:none;margin:0 0 8px;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.runs li{--hc:var(--halal);display:flex;flex-direction:column;align-items:center;gap:2px;padding:16px 10px;border-radius:18px;background:var(--card);border:1px solid var(--line)}.runs b{font-size:18pt}.runs em{font-style:normal;font-weight:600;color:var(--hc)}
.bars{list-style:none;margin:0;padding:0}.bars li{margin:0 0 14px}.bars li>span{display:flex;justify-content:space-between;margin-bottom:6px}.bars i{display:block;height:12px;border-radius:99px;background:linear-gradient(to right,var(--brand) var(--p),var(--line) var(--p))}
.ib-empty{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;padding:60px 0}.ib-empty h2{margin:6px 0 0}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 10px}
.chip{font:inherit;font-size:11pt;cursor:pointer;padding:8px 14px;border-radius:10px;border:1.5px solid var(--line-2);background:var(--card);color:var(--ink);text-align:left}
.chip:hover{border-color:var(--q);background:var(--q-bg)}
.chip.sel{border-color:var(--q);background:var(--q);color:#1a1205}
.chip.other{border-style:dashed}
table{border-collapse:separate;border-spacing:0;width:100%;background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;margin:6px 0}
td,th{padding:11px 13px;text-align:left;vertical-align:top;font-size:11pt;border-bottom:1px solid var(--line)}
th{background:var(--card-2);color:var(--muted);font-weight:600;font-size:10pt;text-transform:uppercase;letter-spacing:.5px}
tr:last-child td{border-bottom:0}tbody tr:hover td{background:var(--card-2)}
.kv td:first-child{width:200px;color:var(--muted);font-weight:600}
.badge{display:inline-block;padding:3px 12px;border-radius:999px;font-size:10.5pt;font-weight:700;white-space:nowrap;border:1px solid transparent}
.badge.big{font-size:13pt;padding:6px 18px}
.Halal{color:var(--halal);background:var(--halal-bg);border-color:var(--halal-line)}.Doubtful{color:var(--doubt);background:var(--doubt-bg);border-color:var(--doubt-line)}
.Haram{color:var(--haram);background:var(--haram-bg);border-color:var(--haram-line)}.Check{color:var(--check);background:var(--check-bg)}
.code{color:var(--muted);font-size:10.5pt;margin-left:6px;font-weight:600;text-decoration:none;position:relative}
a.code{border-bottom:1px dotted var(--line-2)}a.code:hover{color:var(--ink)}
a.code[data-tip]:hover::after{content:attr(data-tip);position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);white-space:nowrap;background:var(--ink);color:var(--bg);font-weight:600;font-size:10pt;padding:6px 10px;border-radius:8px;z-index:20;box-shadow:var(--shadow)}
.banner{display:flex;gap:12px;align-items:flex-start;padding:14px 18px;border-radius:14px;margin:0 0 18px;background:var(--chg-bg);border:1px solid var(--chg);color:var(--ink)}
.banner b{color:var(--chg)}
.s-wait{--sc:var(--chg);--sbg:var(--chg-bg)}
.chart{display:flex;gap:28px;align-items:center;flex-wrap:wrap}
.donut{width:180px;height:180px;flex:none}
.donut text{fill:var(--ink);font-family:inherit}
.legend-f{display:grid;gap:8px;flex:1;min-width:240px}
.legend-f button{display:flex;align-items:center;gap:10px;justify-content:flex-start;background:var(--card-2);color:var(--ink);border:1px solid var(--line);font-weight:500;padding:10px 14px}
.legend-f button.on{border-color:var(--brand);box-shadow:0 0 0 1px var(--brand)}
.legend-f .sw{width:14px;height:14px;border-radius:4px;flex:none}
.legend-f .n{margin-left:auto;font-weight:700}.legend-f .p{color:var(--muted);width:52px;text-align:right}
.steps{display:flex;align-items:stretch;gap:10px;flex-wrap:wrap;counter-reset:step}
.step{flex:1 1 190px;position:relative;background:var(--card-2);border:1px solid var(--line);border-radius:14px;padding:16px 18px 16px 58px}
.step::before{counter-increment:step;content:counter(step);position:absolute;left:16px;top:16px;width:30px;height:30px;border-radius:50%;background:var(--grad);color:#fff;display:grid;place-items:center;font-weight:700}
.step b{display:block;margin-bottom:2px}.step span{color:var(--soft);font-size:11pt}
.codes{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
.codecard{border-radius:14px;padding:14px 16px;border:1px solid var(--line);background:var(--card-2);border-top:4px solid var(--cc)}
.codecard:target{box-shadow:0 0 0 2px var(--cc)}
.codecard .cc{font-size:18pt;font-weight:700;color:var(--cc);margin-right:8px}.codecard .nm{font-weight:600}
.codecard p{margin:6px 0 0;color:var(--soft);font-size:11pt}
.cc-Halal{--cc:var(--halal)}.cc-Doubtful{--cc:var(--doubt)}.cc-Haram{--cc:var(--haram)}.cc-Check{--cc:var(--check)}
details.type{border:1px solid var(--line);border-radius:14px;background:var(--card-2);margin:10px 0;overflow:hidden}
details.type summary{cursor:pointer;padding:14px 18px;font-weight:600;list-style:none;display:flex;gap:12px;align-items:baseline}
details.type summary::-webkit-details-marker{display:none}
details.type summary::before{content:"\\25B8";color:var(--brand-ink)}details.type[open] summary::before{content:"\\25BE"}
details.type summary small{color:var(--muted);font-weight:400}
details.type ol{margin:0;padding:4px 18px 16px 42px}
details.type li{padding:8px 0;border-bottom:1px solid var(--line)}details.type li:last-child{border-bottom:0}
.outcome{display:inline-block;margin-top:4px;font-size:10.5pt;font-weight:600;padding:2px 10px;border-radius:999px;background:var(--card);border:1px solid var(--line-2);color:var(--soft)}
.outcome.Halal{color:var(--halal);background:var(--halal-bg);border-color:var(--halal-line)}.outcome.Doubtful{color:var(--doubt);background:var(--doubt-bg);border-color:var(--doubt-line)}.outcome.Haram{color:var(--haram);background:var(--haram-bg);border-color:var(--haram-line)}.outcome.Check{color:var(--check);background:var(--check-bg)}
.judge{display:inline-block;margin-left:8px;font-size:9.5pt;font-weight:700;color:var(--q);border:1px solid var(--q);border-radius:999px;padding:0 8px}
.nf{color:var(--muted);font-size:10pt;margin-left:6px}
.step-arrow{display:grid;place-items:center;font-size:20pt;color:var(--brand-ink);flex:none}
@media (max-width:820px){.step-arrow{transform:rotate(90deg);width:100%}}
.howto{display:flex;flex-wrap:wrap;gap:10px 22px;align-items:center;padding:12px 16px;border:1px dashed var(--line-2);border-radius:12px;margin-bottom:14px;color:var(--soft);font-size:10.5pt}
.howto .hstep{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--grad);color:#fff;font-style:normal;font-weight:700;margin-right:4px}
.howto .no{color:var(--muted)}
.jump{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px;margin-bottom:8px;align-items:start}
.jump .fam{background:var(--card-2);border:1px solid var(--line);border-radius:14px;padding:12px 14px}
.jump .fam-name{display:block;font-size:9.5pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--brand-ink);margin-bottom:6px}
.jump a{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;color:var(--ink);text-decoration:none;font-size:11pt;border-top:1px solid var(--line)}
.jump a:first-of-type{border-top:0}.jump a:hover{color:var(--brand-ink)}
.mini{display:inline-flex;gap:3px;align-items:center;flex:none}
.mini .d{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--line-2)}
.d.Halal{background:var(--halal)}.d.Doubtful{background:var(--doubt)}.d.Haram{background:var(--haram)}.d.Check{background:var(--check)}
.fam-head{margin:22px 0 4px;font-size:12pt;color:var(--brand-ink);letter-spacing:.04em;text-transform:uppercase}
details.type summary{align-items:center;flex-wrap:wrap}
details.type summary .t-name{font-size:12.5pt}
details.type summary small{flex-basis:100%;padding-left:22px}
.ladder{padding:6px 18px 18px}
.rung{display:grid;grid-template-columns:44px 1fr minmax(170px,32%);gap:12px;align-items:start}
.rung .node{position:relative;display:flex;flex-direction:column;align-items:center;align-self:stretch}
.rung .node>span{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:10.5pt;background:var(--card);border:2px solid var(--brand);color:var(--brand-ink);z-index:1}
.rung.end .node>span{background:var(--grad);border-color:transparent;color:#fff}
.rung .node::after{content:"";position:absolute;top:30px;bottom:-12px;width:2px;background:var(--line-2)}
.rung:last-child .node::after{display:none}
.rung .node .no{position:absolute;top:44px;font-style:normal;font-size:9pt;font-weight:700;color:var(--muted);background:var(--card-2);padding:2px 0;z-index:1}
.rung .q{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 14px;margin-bottom:14px}
.rung.end .q{border-style:dashed}
.rung .q small{font-family:'IBM Plex Mono',monospace;color:var(--muted);font-size:9.5pt}
.rung .q p{margin:2px 0 0}.rung .q .nf{margin:6px 0 0;font-size:10pt}
.yes-out{align-self:center;margin-bottom:14px;font-size:10.5pt;font-weight:600;padding:8px 12px;border-radius:12px;background:var(--card);border:1px solid var(--line-2);color:var(--soft)}
.yes-out.Halal{color:var(--halal);background:var(--halal-bg);border-color:var(--halal-line)}.yes-out.Doubtful{color:var(--doubt);background:var(--doubt-bg);border-color:var(--doubt-line)}
.yes-out.Haram{color:var(--haram);background:var(--haram-bg);border-color:var(--haram-line)}.yes-out.Check{color:var(--check);background:var(--check-bg)}
.howto .yes-out{display:inline-block;padding:2px 10px;margin:0 4px 0 0}
@media (max-width:820px){.rung{grid-template-columns:36px 1fr}.yes-out{grid-column:2;margin-top:-8px}}
tr.elig td:first-child{box-shadow:inset 4px 0 0 var(--ok)}
tr.elig{background:var(--ok-bg)}
.tag-ok{display:inline-block;margin-top:4px;color:var(--ok);border:1px solid var(--ok);border-radius:999px;padding:0 10px;font-size:10pt;font-weight:700}
.card.oneclick{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-top:0}
.libbar{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px}
.libbar input{max-width:420px}
.pager{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:14px}
.pager button{background:var(--card-2);color:var(--ink);border:1px solid var(--line-2);padding:6px 12px;min-width:40px}
.pager button.on{background:var(--grad);color:#fff;border-color:transparent}
.pager button:disabled{opacity:.4;cursor:default}

.same{color:var(--ok);font-weight:700}.changed{color:var(--haram);font-weight:700}.muted{color:var(--muted)}
.flag{display:inline-block;margin-top:4px;color:var(--q);background:var(--q-bg);border-radius:999px;padding:1px 10px;font-size:10pt;font-weight:700}
.token a{font-weight:600;text-decoration:none;color:var(--ink)}.token a:hover{color:var(--brand-ink)}.token .muted{font-size:10pt}
button,.btn{font:inherit;font-size:11pt;font-weight:600;padding:9px 18px;border-radius:10px;border:0;background:var(--grad);color:#fff;cursor:pointer;text-decoration:none;display:inline-block}
button:hover,.btn:hover{filter:brightness(1.1)}
button.approve{background:linear-gradient(90deg,#1fa57f,#2dbe95);color:#fff}
button.ghost,.btn.ghost{background:var(--card);color:var(--ink);border:1px solid var(--line-2)}
button:disabled{opacity:.4;cursor:default;filter:none}
form.inline{display:inline}
textarea,input{font:inherit;font-size:11pt;width:100%;padding:10px 12px;border:1px solid var(--line-2);border-radius:10px;background:var(--bg-2);color:var(--ink)}
textarea:focus,input:focus{outline:2px solid var(--brand);border-color:transparent}
input[type=checkbox]{width:auto}
.hero{display:flex;gap:18px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
.arrow{font-size:16pt;color:var(--muted)}
.actions{display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap}
.pbar{display:flex;height:18px;border-radius:999px;background:var(--line);overflow:hidden;margin:8px 0 12px;box-shadow:inset 0 0 0 1px var(--line-2)}
.pbar span{display:block;height:100%}
.b-ok{background:var(--grad);box-shadow:0 0 16px rgba(45,190,149,.45)}.b-dr{background:linear-gradient(90deg,#e8b04a,#f0c46e)}.b-to{background:transparent}
.dot.b-to{border:1px solid var(--line-2)}
.legend{display:flex;gap:22px;flex-wrap:wrap;font-size:11pt;color:var(--soft)}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:middle}
.forms{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin-top:6px}
.row2{display:flex;gap:8px}
.field{display:block;flex:1;font-size:13px;font-weight:600}.field .muted{font-weight:400}.field input{display:block;width:100%;margin-top:4px;font-weight:400}.row2 input[name=ticker],.row2 input[name=size]{max-width:140px}
.note{background:var(--q-bg);padding:12px 16px;border-radius:10px;border:1px solid var(--doubt-line)}
.key{font-family:"IBM Plex Mono",monospace;font-size:12pt;background:var(--card-2);padding:8px;word-break:break-all}
.empty{color:var(--muted);font-style:italic;margin:4px 0}
.Pass{color:var(--halal);font-weight:700}.Concern{color:var(--doubt);font-weight:700}.Fail{color:var(--haram);font-weight:700}
@media print{header,.topline,form,button,.back,nav{display:none}body{background:#fff;color:#000}main{padding:0}.section,.card{box-shadow:none}}
`;

/** Clicking an offered option writes it into that question's answer box; "Other" clears the box for a written answer. */
const js = `
function sortTable(th) {
  var row = th.parentNode, table = th.closest('table'), tbody = table.tBodies[0];
  var idx = Array.prototype.indexOf.call(row.children, th);
  var dir = th.getAttribute('data-dir') === 'asc' ? 'desc' : 'asc';
  Array.prototype.forEach.call(row.children, function (h) { h.removeAttribute('data-dir'); });
  th.setAttribute('data-dir', dir);
  var key = function (r) { var c = r.cells[idx]; return c ? (c.getAttribute('data-sort') || c.textContent.trim().toLowerCase()) : ''; };
  var rows = Array.prototype.slice.call(tbody.rows);
  rows.sort(function (a, b) { var n = key(a).localeCompare(key(b), undefined, { numeric: true }); return dir === 'asc' ? n : -n; });
  rows.forEach(function (r) { tbody.appendChild(r); });
  try { sessionStorage.setItem(sortKey(table), idx + ':' + dir); } catch (err) {}
  if (table.id === 'lib-table') libRender(libPage);
}
/* Remember each table's sort order and the page's scroll position for this browser tab, so approving or
   returning a token brings you back to the same place, sorted the same way. */
function sortKey(table) {
  var sec = table.closest('section'), all = document.querySelectorAll('table.sortable');
  return 'desk-sort:' + location.pathname + ':' + ((sec && sec.id) || Array.prototype.indexOf.call(all, table));
}
function restoreSorts() {
  document.querySelectorAll('table.sortable').forEach(function (table) {
    var saved = null;
    try { saved = sessionStorage.getItem(sortKey(table)); } catch (err) {}
    if (!saved) return;
    var p = saved.split(':'), th = table.tHead && table.tHead.rows[0].children[+p[0]];
    if (!th || !th.hasAttribute('data-sortable')) return;
    th.setAttribute('data-dir', p[1] === 'asc' ? 'desc' : 'asc');
    sortTable(th);
  });
}
var POS_KEY = 'desk-pos:' + location.pathname;
function savePos() { try { sessionStorage.setItem(POS_KEY, JSON.stringify({ y: window.scrollY, t: Date.now() })); } catch (err) {} }
function restorePos() {
  /* The Inbox opens every item at its top: the next token must never appear with its Publish button already in view. */
  if (location.pathname === '/desk/inbox') { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; window.scrollTo(0, 0); return; }
  var saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(POS_KEY) || 'null'); } catch (err) {}
  if (saved && 30 * 60 * 1000 > Date.now() - saved.t) {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    requestAnimationFrame(function () { window.scrollTo(0, saved.y); });
  }
}
window.addEventListener('pagehide', savePos);
document.addEventListener('submit', savePos, true);
document.addEventListener('click', function (e) { if (e.target.closest('a[href]')) savePos(); }, true);

/* Approved page: search by name or ticker, the chart's result filter, and pages of 100. */
var libPage = 1, libFilter = null;
function libRender(page) {
  var table = document.getElementById('lib-table');
  if (!table) return;
  var size = +table.getAttribute('data-page-size') || 100;
  var box = document.getElementById('lib-search'), q = box ? box.value.trim().toLowerCase() : '';
  var rows = Array.prototype.slice.call(table.tBodies[0].rows);
  var hits = rows.filter(function (tr) {
    if (libFilter === 'screened' ? !tr.getAttribute('data-status') : libFilter && tr.getAttribute('data-status') !== libFilter && tr.getAttribute('data-stage') !== libFilter) return false;
    return !q || tr.cells[0].textContent.toLowerCase().indexOf(q) !== -1;
  });
  var pages = Math.max(1, Math.ceil(hits.length / size));
  libPage = Math.min(Math.max(1, page), pages);
  var from = (libPage - 1) * size, to = from + size;
  rows.forEach(function (tr) { tr.style.display = 'none'; });
  hits.slice(from, to).forEach(function (tr) { tr.style.display = ''; });
  var shown = document.getElementById('lib-shown');
  if (shown) shown.textContent = hits.length ? 'Showing ' + (from + 1) + '–' + Math.min(to, hits.length) + ' of ' + hits.length : 'No token matches';
  var pager = document.getElementById('lib-pager');
  if (!pager) return;
  pager.textContent = '';
  if (pages === 1) return;
  var add = function (label, n, on, off) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.setAttribute('data-page', String(n));
    if (on) b.className = 'on';
    if (off) b.disabled = true;
    pager.appendChild(b);
  };
  add('‹ Previous', libPage - 1, false, libPage === 1);
  for (var i = 1; pages >= i; i++) add(String(i), i, i === libPage, false);
  add('Next ›', libPage + 1, false, libPage === pages);
}
document.addEventListener('click', function (e) {
  var b = e.target.closest('#lib-pager [data-page]');
  if (!b || b.disabled) return;
  libRender(+b.getAttribute('data-page'));
  var t = document.getElementById('lib-table');
  if (t) t.closest('section').scrollIntoView({ behavior: 'smooth' });
});
document.addEventListener('input', function (e) { if (e.target.id === 'lib-search') libRender(1); });
document.addEventListener('click', function (e) {
  var f = e.target.closest('[data-filter]');
  if (!f) return;
  var want = f.getAttribute('data-filter'), on = f.classList.contains('on');
  document.querySelectorAll('[data-filter]').forEach(function (b) { b.classList.remove('on'); });
  if (!on && want !== 'all') f.classList.add('on');
  if (document.getElementById('lib-table')) { libFilter = (on || want === 'all') ? null : want; libRender(1); return; }
  document.querySelectorAll('tr[data-status]').forEach(function (tr) {
    tr.style.display = (on || want === 'all' || tr.getAttribute('data-status') === want) ? '' : 'none';
  });
});
document.addEventListener('click', function (e) {
  if (!e.target.closest('#theme-toggle')) return;
  var root = document.documentElement, next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  if (next === 'dark') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', 'light');
  try { localStorage.setItem('desk-theme', next === 'dark' ? '' : 'light'); } catch (err) {}
});
document.addEventListener('click', function (e) {
  var th = e.target.closest('th[data-sortable]');
  if (th) sortTable(th);
});
document.addEventListener('click', function (e) {
  var b = e.target.closest('[data-fill],[data-other]');
  if (!b) return;
  var form = b.closest('form');
  var box = form.querySelector('textarea');
  form.querySelectorAll('.chip').forEach(function (c) { c.classList.remove('sel'); });
  b.classList.add('sel');
  if (b.hasAttribute('data-fill')) { box.value = b.getAttribute('data-fill'); } else { box.value = ''; }
  box.focus();
});
restoreSorts();
libRender(1);
restorePos();
/* A link such as /desk/tokens#checker opens the list already filtered; #details opens that fold. */
(function () {
  var h = location.hash.slice(1), f = null;
  if (!h) return;
  document.querySelectorAll('[data-filter]').forEach(function (b) { if (b.getAttribute('data-filter') === h) f = b; });
  if (f) f.click();
  var d = document.getElementById(h);
  if (d && d.tagName === 'DETAILS') { d.open = true; d.scrollIntoView(); }
})();
`;

const MENU: [string, string][] = [
  ["/desk/inbox", "Inbox"],
  ["/desk/tokens", "Tokens"],
  ["/desk/rulebook", "Rulebook"],
  ["/desk/system", "System"],
];
/** The pages the Inbox replaces, kept until the Scholar has worked with it on real items. */
const OLD_PAGES: [string, string][] = [["/desk/queue", "To do"], ["/desk/questions", "Questions"], ["/desk/copies", "Copies"]];

export function Layout({ title, active, children }: { title: string; active?: string; children: Child }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title} · Scholar's Desk · Najm Screener</title>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap" />
        <script dangerouslySetInnerHTML={{ __html: "try{var t=localStorage.getItem('desk-theme');if(t)document.documentElement.setAttribute('data-theme',t)}catch(e){}" }} />
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <div class="topline"></div>
        <header>
          <div class="bar">
            <a class="brand" href="/desk/inbox">
              <img class="logo" src={NAJM_STAR} alt="Najm" />
              <span>Scholar's Desk<small>Najm Screener</small></span>
            </a>
            <nav>
              {MENU.map(([href, label]) => <a href={href} class={href === active ? "on" : ""}>{label}</a>)}
              <button id="theme-toggle" type="button" title="Switch between night and day colours">Day / Night</button>
              <details class="old"><summary>Old pages</summary><div>{OLD_PAGES.map(([href, label]) => <a href={href} class={href === active ? "on" : ""}>{label}</a>)}</div></details>
            </nav>
          </div>
        </header>
        <main>
          <h1>{title}</h1>
          {children}
        </main>
        <script dangerouslySetInnerHTML={{ __html: js }} />
      </body>
    </html>
  );
}

/** A coloured status pill with the code beside it. */
export const Status = ({ status, code, big }: { status: string | null; code?: string | null; big?: boolean }) =>
  status ? (
    <span>
      <span class={`badge ${status.split(" ")[0]}${big ? " big" : ""}`}>{status}</span>
      {code && (CODE_BY_ID[code]
        ? <a class="code" href={`/desk/rulebook#code-${code}`} data-tip={`${code}: ${CODE_BY_ID[code].name}`}>{code}</a>
        : <span class="code">{code}</span>)}
    </span>
  ) : <span class="muted">—</span>;

/** A coloured, numbered section panel. */
export const Section = ({ cls, num, title, count, hint, children, id }: {
  cls: string; num?: string; title: string; count?: number; hint?: string; children: Child; id?: string;
}) => (
  <section class={`section ${cls}`} id={id}>
    <div class="head">
      {num && <span class="num">{num}</span>}
      <h2>{title}</h2>
      {count !== undefined && <span class="count">{count}</span>}
    </div>
    <div class="body">
      {hint && <p class="hint">{hint}</p>}
      {children}
    </div>
  </section>
);
