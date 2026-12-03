(() => {
    const script = document.currentScript;
    if (!script || document.querySelector('.sticky-home-button')) return;

    const pageName = location.pathname.split('/').pop().toLowerCase();
    const pagesWithExistingHomeNavigation = new Set([
        '404.html',
        'credit-customers.html',
        'dashboard.html',
        'dash-board-easy.html',
        'developer-contact.html',
        'sales.html',
        'user-data.html',
        'yitbarekzewde.html'
    ]);
    if (pagesWithExistingHomeNavigation.has(pageName)) return;

    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('home-button.css', script.src).href;
    document.head.appendChild(stylesheet);

    const home = document.createElement('a');
    home.className = 'sticky-home-button';
    home.href = new URL('../index.html', script.src).href;
    home.setAttribute('aria-label', 'Go to Easy Receipt home');
    home.title = 'Home';
    home.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg><span>Home</span>';

    if (document.querySelector('.sticky-bottom-nav, .bottom-nav, .bottom-bar')) {
        home.classList.add('sticky-home-button-above-nav');
    }

    const homeUrl = new URL(home.href);
    const isHomePage = location.pathname === homeUrl.pathname || location.pathname === new URL('.', homeUrl).pathname;
    if (isHomePage) {
        home.classList.add('sticky-home-button-modal-only');
        const syncModalVisibility = () => {
            const hasOpenModal = Array.from(document.querySelectorAll('.modal'))
                .some(modal => getComputedStyle(modal).display !== 'none');
            home.classList.toggle('sticky-home-button-visible', hasOpenModal);
        };
        new MutationObserver(syncModalVisibility).observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'style'],
            subtree: true
        });
        syncModalVisibility();
        home.addEventListener('click', event => {
            event.preventDefault();
            const topModal = Array.from(document.querySelectorAll('.modal'))
                .filter(modal => getComputedStyle(modal).display !== 'none')
                .sort((first, second) => Number(getComputedStyle(first).zIndex) - Number(getComputedStyle(second).zIndex))
                .pop();
            const closeButton = topModal?.querySelector('.close-modal');
            if (closeButton) closeButton.click();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    document.body.appendChild(home);
})();
