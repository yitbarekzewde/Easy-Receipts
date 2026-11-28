const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'sales.js'), 'utf8');
const helpersStart = source.indexOf('    function isInternationalBarcode(');
const helpersEnd = source.indexOf('    async function importInternationalProduct(', helpersStart);
assert.ok(helpersStart >= 0 && helpersEnd > helpersStart);
const helpers = vm.runInNewContext(
    `${source.slice(helpersStart, helpersEnd)}\n({ isInternationalBarcode, normalizeOpenFoodFactsProduct })`
);

test('international barcode lookup accepts common GTIN lengths only', () => {
    for (const barcode of ['01234567', '012345678901', '0123456789012', '01234567890123']) {
        assert.equal(helpers.isInternationalBarcode(barcode), true);
    }
    for (const barcode of ['', '1234567', '123456789', '12345678901', 'ABC12345']) {
        assert.equal(helpers.isInternationalBarcode(barcode), false);
    }
});

test('Open Food Facts product details form a readable stock item name', () => {
    const product = helpers.normalizeOpenFoodFactsProduct({
        product_name: 'Noodles',
        product_name_en: 'Instant noodles',
        brands: 'Example Brand, Other Brand',
        quantity: '70 g'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(product)), {
        name: 'Example Brand Instant noodles (70 g)',
        category: 'Imported barcode product'
    });
    assert.equal(helpers.normalizeOpenFoodFactsProduct({ product_name: '' }), null);
});
