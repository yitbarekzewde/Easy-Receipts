const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'home-button.js'), 'utf8');

function runHomeButton(pathname) {
    const bodyChildren = [];
    const headChildren = [];
    const document = {
        currentScript: { src: 'https://example.com/public/home-button.js' },
        body: { appendChild: element => bodyChildren.push(element) },
        head: { appendChild: element => headChildren.push(element) },
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: tagName => ({
            tagName,
            classList: { add() {}, toggle() {} },
            setAttribute() {},
            addEventListener() {}
        })
    };
    const context = vm.createContext({
        document,
        location: { pathname },
        URL,
        window: { scrollTo() {} },
        getComputedStyle: () => ({ display: 'none', zIndex: '0' }),
        MutationObserver: class { observe() {} }
    });
    vm.runInContext(source, context);
    return { bodyChildren, headChildren };
}

test('sticky home button is omitted from pages with their own home navigation', () => {
    for (const page of [
        'sales.html',
        'credit-customers.html',
        'dashboard.html',
        'dash-board-easy.html',
        'developer-contact.html',
        'user-data.html',
        'YitbarekZewde.html',
        '404.html'
    ]) {
        const { bodyChildren, headChildren } = runHomeButton(`/public/${page}`);
        assert.equal(bodyChildren.length, 0, `${page} should not show a floating Home button`);
        assert.equal(headChildren.length, 0, `${page} should not load the button stylesheet`);
    }
});

test('sticky home button remains available on regular pages', () => {
    const { bodyChildren, headChildren } = runHomeButton('/public/login.html');
    assert.equal(bodyChildren.length, 1);
    assert.equal(headChildren.length, 1);
    assert.equal(bodyChildren[0].href, 'https://example.com/index.html');
});
