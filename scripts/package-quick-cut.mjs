import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const output = resolve(process.argv[2] || 'Faceless-Quick-Cut.html');
const source = new URL('../public/local-studio/', import.meta.url);
const [html, css, js] = await Promise.all(['index.html', 'studio.css', 'studio.js']
  .map((file) => readFile(new URL(file, source), 'utf8')));

if (/<\/(script|style)/i.test(js) || /<\/style/i.test(css)) {
  throw new Error('Quick Cut assets contain an HTML closing tag.');
}
const inline = html
  .replace('  <link rel="stylesheet" href="studio.css">', () => '  <style>\n' + css + '  </style>')
  .replace('  <script defer src="studio.js"></script>\n', '')
  .replace('</body>', () => '<script>\n' + js + '</script>\n</body>');
await writeFile(output, inline);
console.log(output);
