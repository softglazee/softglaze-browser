'use strict';
// Builds the hosted start page for start.softglaze.net into dist-start/ (index.html, .htaccess,
// robots.txt). The app opens it with the profile's details after the # (never sent to the server) and
// falls back to the local copy when it does not load. Upload the three files to the subdomain root.
const fs = require('node:fs');
const path = require('node:path');
const { renderStartPage } = require('../src/main/startPage');

const OUT = path.join(__dirname, '..', 'dist-start');
fs.mkdirSync(OUT, { recursive: true });

const html = renderStartPage({ title: 'SoftGlaze Browser', profileId: '', proxyLabel: 'SoftGlaze Browser profile', geo: null, startPageLinks: [], appVersion: '' });
fs.writeFileSync(path.join(OUT, 'index.html'), html);

// Nothing but this page is served. noindex everywhere, no referrer to any site a profile opens from here,
// no framing, and a CSP that allows only the inline page itself and the three IP lookups it makes.
const csp = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:',
  'connect-src https://ipwho.is https://get.geojs.io', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join('; ');
const htaccess = `Options -Indexes
DirectoryIndex index.html
RewriteEngine On
RewriteCond %{REQUEST_URI} !^/(index\.html|robots\.txt)?$
RewriteRule ^ / [R=302,L]
<IfModule mod_headers.c>
  Header always set X-Robots-Tag "noindex, nofollow, noarchive"
  Header always set Referrer-Policy "no-referrer"
  Header always set X-Content-Type-Options "nosniff"
  Header always set X-Frame-Options "DENY"
  Header always set Strict-Transport-Security "max-age=31536000"
  Header always set Permissions-Policy "camera=(), microphone=(), geolocation=()"
  Header always set Content-Security-Policy "${csp}"
  <FilesMatch "\.html$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
<IfModule mod_deflate.c>
  AddOutputFilterByType DEFLATE text/html text/plain
</IfModule>
`;
fs.writeFileSync(path.join(OUT, '.htaccess'), htaccess);
fs.writeFileSync(path.join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
console.log(`dist-start: index.html ${html.length} bytes, .htaccess, robots.txt`);
