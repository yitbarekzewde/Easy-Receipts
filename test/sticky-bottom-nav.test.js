const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

for (const file of ['index.html', path.join('public', 'index.html')]) {
    test(`sticky bottom navigation opens customers instead of Add to Store in ${file}`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const navigation = source.match(/<div class="sticky-bottom-nav">([\s\S]*?)<\/div>/);
        assert.ok(navigation);
        assert.match(navigation[1], /onclick="handleMenuClick\('customers'\)"/);
        assert.match(navigation[1], /aria-label="Manage customers"/);
        assert.match(navigation[1], /<span>Customers<\/span>/);
        assert.doesNotMatch(navigation[1], /Add to Store|stockManager\.openStockItemForm/);
    });
}
