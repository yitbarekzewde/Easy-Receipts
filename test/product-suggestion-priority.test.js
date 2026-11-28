const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const helperStart = source.indexOf('function prioritizeProductSuggestions(');
const helperEnd = source.indexOf('\nclass InventoryPriceManager', helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart);
const prioritizeProductSuggestions = vm.runInNewContext(
    `${source.slice(helperStart, helperEnd)}\nprioritizeProductSuggestions`
);

test('product names starting with the query appear before names containing it', () => {
    const suggestions = [
        { name: 'Banana' },
        { name: 'Apricot' },
        { name: 'Apple' },
        { name: 'Cranberry' }
    ];

    assert.deepEqual(
        Array.from(prioritizeProductSuggestions(suggestions, 'a'), item => item.name),
        ['Apple', 'Apricot', 'Banana', 'Cranberry']
    );
});

test('suggestion priority ignores query casing and sorts prefix matches alphabetically', () => {
    const suggestions = [
        { name: 'almond milk' },
        { name: 'Apple' },
        { name: 'Green apple' }
    ];

    assert.deepEqual(
        Array.from(prioritizeProductSuggestions(suggestions, 'AP'), item => item.name),
        ['Apple', 'almond milk', 'Green apple']
    );
});
