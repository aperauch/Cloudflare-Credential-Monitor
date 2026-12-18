// Renders a Markdown document (ARCHITECTURE.md by default) to a PDF next to it, with each diagram as a vector image on
// its own landscape page after the section that shows it. Text pages are portrait US Letter with page numbers.
// Needs pandoc and Google Chrome (set CHROME to use another Chromium). Usage: node scripts/render-pdf.mjs [file.md ...]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const product = "Credential expiry monitor";

const escapeHtml = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cssString = (value) => `"${value.replace(/["\\]/g, "\\$&")}"`;

function css(footer) {
  return `
@page {
  size: letter;
  margin: 0.7in 0.75in 0.8in;
  @bottom-left { content: ${cssString(footer)}; font: 8pt "Helvetica Neue", Helvetica, Arial, sans-serif; color: #6b7280; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt "Helvetica Neue", Helvetica, Arial, sans-serif; color: #6b7280; }
}
@page diagram { size: letter landscape; margin: 0.45in 0.5in 0.6in; }
html { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 9.5pt; line-height: 1.45; color: #1f2937; }
body { margin: 0; }
header#title-block-header { margin: 1.4in 0 28pt; padding-bottom: 14pt; border-bottom: 2.5pt solid #f6821f; }
h1.title { font-size: 28pt; line-height: 1.15; margin: 0 0 6pt; color: #111827; }
p.subtitle { font-size: 15pt; color: #4b5563; margin: 0 0 14pt; }
p.date { font-size: 9pt; color: #6b7280; margin: 0; }
nav#TOC { break-after: page; }
nav#TOC::before { content: "Contents"; display: block; font-size: 12pt; font-weight: 700; color: #111827; margin-bottom: 6pt; }
nav#TOC ul { list-style: none; padding-left: 0; margin: 0; }
nav#TOC ul ul { padding-left: 14pt; }
nav#TOC li { margin: 3pt 0; }
nav#TOC a { color: #1f2937; }
h2 { font-size: 15pt; margin: 24pt 0 8pt; padding-bottom: 3pt; border-bottom: 0.75pt solid #e5e7eb; color: #111827; break-after: avoid; }
h3 { font-size: 11.5pt; margin: 16pt 0 6pt; color: #111827; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
p:has(> strong:only-child) { break-after: avoid; }
ul, ol { padding-left: 18pt; }
li { margin: 2pt 0; }
a { color: #0051c3; text-decoration: none; }
code { font-family: Menlo, Consolas, monospace; font-size: 8.5pt; background: #f3f4f6; border-radius: 2.5pt; padding: 0.5pt 2.5pt; }
pre { font-size: 8.2pt; line-height: 1.4; background: #f6f8fa; border: 0.75pt solid #e5e7eb; border-radius: 4pt; padding: 7pt 9pt; white-space: pre-wrap; break-inside: avoid; }
pre code { background: none; padding: 0; font-size: inherit; }
table { width: 100%; border-collapse: collapse; margin: 8pt 0 12pt; font-size: 8.7pt; line-height: 1.35; break-inside: avoid; }
thead { display: table-header-group; }
th { background: #f3f4f6; text-align: left; font-weight: 600; }
th, td { border: 0.75pt solid #d1d5db; padding: 4pt 6pt; vertical-align: top; }
tr { break-inside: avoid; }
td code, th code { font-size: 7.9pt; }
.figref { font-size: 9pt; font-style: italic; color: #6b7280; margin: -2pt 0 8pt; break-after: avoid; }
figure.diagram { page: diagram; break-before: page; break-after: page; margin: 0; text-align: center; }
figure.diagram img { display: block; margin: 0 auto; max-width: 100%; max-height: 7in; }
figure.diagram figcaption { margin-top: 8pt; font-size: 9pt; color: #4b5563; }
`;
}

/** Moves each section's SVG images to the end of that section as numbered figures. */
function withFigures(markdown, sourceDir) {
  let count = 0;
  return markdown
    .split(/(?=^## )/m)
    .map((section) => {
      const figures = [];
      let text = section.replace(/^!\[([^\]]*)\]\(([^)\s]+\.svg)\)[ \t]*\n+/gm, (_, alt, src) => {
        count += 1;
        const url = pathToFileURL(resolve(sourceDir, src)).href;
        figures.push(`<figure class="diagram"><img src="${url}" alt="${escapeHtml(alt)}"><figcaption>Figure ${count}. ${escapeHtml(alt)}</figcaption></figure>`);
        return "";
      });
      if (figures.length === 0) return section;
      const first = count - figures.length + 1;
      const label = figures.length === 1 ? `Figure ${first} follows this section.` : `Figures ${first}–${count} follow this section.`;
      text = text.replace(/^(## .*\n)/, `$1\n<p class="figref">${label}</p>\n`);
      return `${text.trimEnd()}\n\n${figures.join("\n\n")}\n\n`;
    })
    .join("");
}

/**
 * Links to repository files can't work in a PDF, so they become plain text (anchors and web links stay). Pandoc's
 * column widths come from the `| --- |` separators, which are all equal here, so the browser sizes columns instead.
 */
const forPrint = (html) =>
  html.replace(/<a href="(?!#|https?:|mailto:)[^"]*"[^>]*>([\s\S]*?)<\/a>/g, "$1").replace(/<colgroup>[\s\S]*?<\/colgroup>/g, "");

function render(file) {
  const source = resolve(root, file);
  const markdown = readFileSync(source, "utf8");
  const heading = markdown.match(/^# (.+)$/m)?.[1]?.trim() ?? basename(file, ".md");
  const body = withFigures(markdown.replace(/^# .+\n+/m, ""), dirname(source));
  const hasOwnContents = /^\*\*Contents\*\*$/m.test(markdown);
  const work = mkdtempSync(join(tmpdir(), "render-pdf-"));
  try {
    writeFileSync(join(work, "doc.md"), body);
    writeFileSync(join(work, "style.html"), `<style>${css(`${product}: ${heading.toLowerCase()}`)}</style>`);
    const date = new Date().toISOString().slice(0, 10);
    execFileSync("pandoc", [
      join(work, "doc.md"),
      "--from=markdown+gfm_auto_identifiers-implicit_figures",
      "--to=html5",
      "--standalone",
      ...(hasOwnContents ? [] : ["--toc", "--toc-depth=2"]),
      // Metadata, not a variable: -V would pass the string "false", which pandoc's template treats as true.
      "--metadata=document-css:false",
      `--metadata=title:${product}`,
      `--metadata=subtitle:${heading}`,
      `--metadata=date:Generated ${date} from ${basename(file)}`,
      "--metadata=lang:en",
      `--include-in-header=${join(work, "style.html")}`,
      `--output=${join(work, "doc.html")}`,
    ]);
    writeFileSync(join(work, "doc.html"), forPrint(readFileSync(join(work, "doc.html"), "utf8")));
    const output = source.replace(/\.md$/, ".pdf");
    execFileSync(
      chrome,
      [
        "--headless",
        "--disable-gpu",
        "--no-pdf-header-footer",
        "--generate-pdf-document-outline",
        "--virtual-time-budget=10000",
        `--print-to-pdf=${output}`,
        pathToFileURL(join(work, "doc.html")).href,
      ],
      { stdio: "ignore" },
    );
    console.log(`Wrote ${output}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const files = process.argv.slice(2);
for (const file of files.length > 0 ? files : ["ARCHITECTURE.md"]) render(file);
