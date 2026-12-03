const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`order copy text omits Qty labels in ${file}`, async () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const start = source.indexOf('const orderingSelection = new Map();');
        const end = source.indexOf('\n// ─── AUTO-RESUME DETECTOR', start);
        const currentOrderStart = source.indexOf('window.getCurrentOrderText = function()');
        const currentOrderEnd = source.indexOf('\nwindow.openShareOptions', currentOrderStart);
        assert.ok(start >= 0 && end > start);
        assert.ok(currentOrderStart >= 0 && currentOrderEnd > currentOrderStart);

        const copied = [];
        const context = vm.createContext({
            window: {
                cartManager: {
                    cart: [
                        { name: 'Coca Cola 2L', qty: 6 },
                        { name: 'coca cola 2l', qty: 4 },
                        { name: 'Bread', qty: 2 }
                    ]
                }
            },
            navigator: { clipboard: { writeText: async text => copied.push(text) } },
            inventoryPriceManager: {
                getAutoPrices: () => ({
                    first: { originalName: 'gukghukh' },
                    second: { originalName: 'Item' }
                })
            },
            alert() {}
        });
        vm.runInContext(source.slice(start, end), context);
        vm.runInContext(source.slice(currentOrderStart, currentOrderEnd), context);

        await context.window.copyCurrentOrder();
        assert.equal(copied[0], 'Coca Cola 2L 10\nBread 2');

        vm.runInContext("orderingSelection.set('first', 6); orderingSelection.set('second', 2);", context);
        await context.window.copySelectedOrderingItems();
        assert.equal(copied[1], 'gukghukh 6\nItem 2');
        assert.doesNotMatch(copied.join('\n'), /\|\s*Qty:/);
    });
}
