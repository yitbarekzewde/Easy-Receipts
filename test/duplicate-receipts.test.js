const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadDuplicateHelpers(file, nextFunction) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const start = source.indexOf('function findSameDayDuplicateReceipt(');
    const end = source.indexOf(nextFunction, start);
    assert.ok(start >= 0 && end > start, `Duplicate check not found in ${file}`);
    const context = vm.createContext({});
    return vm.runInContext(
        `${source.slice(start, end)}\n({ findSameDayDuplicateReceipt, buildDuplicateReceiptConfirmationMessage, buildNewReceiptConfirmationMessage })`,
        context
    );
}

for (const [file, nextFunction] of [
    ['main.js', '\nfunction nextDailyReceiptReference'],
    ['public/main.js', '\nfunction nextDailyReceiptReference'],
    ['public/sales.js', '\n    function buildReceiptSharePayload']
]) {
    test(`${file} previews the earliest same-customer duplicate receipt`, () => {
        const { findSameDayDuplicateReceipt, buildDuplicateReceiptConfirmationMessage, buildNewReceiptConfirmationMessage } = loadDuplicateHelpers(file, nextFunction);
        const today = new Date(2026, 10, 28, 12);
        const savedAt = new Date(2026, 10, 28, 9);
        const candidate = {
            client: ' Ada Customer ',
            total: 14.5,
            items: [
                { name: 'Tea', qty: 2, price: 5 },
                { name: 'Bread', qty: 1, price: 4.5 }
            ]
        };
        const earlierReceipt = {
            client: 'ada customer',
            total: 14.5,
            timestamp: savedAt.toISOString(),
            cartSnapshot: [
                { name: 'Bread', qty: 1, price: 4.5 },
                { name: 'Tea', qty: 1, price: 5 },
                { name: 'Tea', qty: 1, price: 5 }
            ]
        };

        const laterReceipt = {
            ...earlierReceipt,
            receiptRef: 'later-receipt',
            timestamp: new Date(2026, 10, 28, 10).toISOString()
        };
        assert.equal(findSameDayDuplicateReceipt(candidate, [earlierReceipt, laterReceipt], today), earlierReceipt);
        assert.equal(findSameDayDuplicateReceipt(candidate, [{
            ...earlierReceipt,
            timestamp: new Date(2026, 10, 27, 9).toISOString()
        }], today), null);
        assert.equal(findSameDayDuplicateReceipt({ ...candidate, client: 'Another customer' }, [earlierReceipt], today), null);
        assert.equal(findSameDayDuplicateReceipt({ ...candidate, total: 15 }, [earlierReceipt], today), null);
        assert.equal(findSameDayDuplicateReceipt({ ...candidate, items: [{ name: 'Coffee', qty: 2, price: 5 }] }, [earlierReceipt], today), null);

        const message = buildDuplicateReceiptConfirmationMessage(candidate.client, earlierReceipt);
        assert.match(message, /Today you already added these items for Ada Customer:/);
        assert.match(message, /Tea: Qty 1, each R 5\.00, total R 5\.00/);
        assert.match(message, /Total price: R 14\.50/);
        assert.match(message, /Do you want to add them again\?/);

        const newReceiptMessage = buildNewReceiptConfirmationMessage(candidate.client, candidate.items, candidate.total);
        assert.match(newReceiptMessage, /New receipt preview for Ada Customer:/);
        assert.match(newReceiptMessage, /Tea: Qty 2, each R 5\.00, total R 10\.00/);
        assert.match(newReceiptMessage, /Total price: R 14\.50/);
        assert.match(newReceiptMessage, /Add these items to Ada Customer's transaction history\?/);
    });
}
