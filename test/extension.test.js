const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

// Normalize objects/arrays created inside a vm context so their prototypes match the host realm.
const plain = (value) => JSON.parse(JSON.stringify(value));

function createStorageMock(initial = {}) {
    const data = structuredClone(initial);
    return {
        data,
        async get(key) {
            if (typeof key === 'string') {
                return key in data ? { [key]: structuredClone(data[key]) } : {};
            }
            return structuredClone(data);
        },
        async set(obj) {
            Object.assign(data, structuredClone(obj));
        },
        async remove(key) {
            delete data[key];
        },
    };
}

function createEventMock() {
    const listeners = [];
    return {
        addListener(fn) {
            listeners.push(fn);
        },
        async emit(...args) {
            const results = [];
            for (const fn of listeners) {
                results.push(await fn(...args));
            }
            return results;
        },
        listeners,
    };
}

function createElement(tagName) {
    const classes = new Set();
    const listeners = new Map();
    const attrs = new Map();
    const el = {
        tagName: tagName.toUpperCase(),
        style: {},
        hidden: false,
        disabled: false,
        value: '',
        textContent: '',
        href: '',
        src: '',
        alt: '',
        className: '',
        children: [],
        classList: {
            toggle(name, force) {
                const next = force === undefined ? !classes.has(name) : Boolean(force);
                if (next) classes.add(name);
                else classes.delete(name);
                return next;
            },
            contains(name) {
                return classes.has(name);
            },
        },
        setAttribute(k, v) {
            attrs.set(k, String(v));
        },
        getAttribute(k) {
            return attrs.get(k) ?? null;
        },
        removeAttribute(k) {
            attrs.delete(k);
        },
        append(...nodes) {
            this.children.push(...nodes);
        },
        replaceChildren(...nodes) {
            this.children = [...nodes];
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        trigger(type, event = {}) {
            for (const fn of listeners.get(type) ?? []) {
                fn(event);
            }
        },
        querySelector() {
            return null;
        },
    };
    return el;
}

test('bookmarks.js parses, formats, deduplicates, and preserves IDs', async () => {
    const syncStorage = createStorageMock({
        favourites: [{ id: 'id-hn', url: 'https://news.ycombinator.com/', name: 'HN' }],
    });
    const localStorage = createStorageMock({
        favouriteIcons: { 'id-hn': 'icon-hn', 'id-old': 'icon-old' },
    });

    const context = vm.createContext({
        globalThis: {},
        crypto: { randomUUID: () => 'uuid-new-1' },
        URL,
        module: { exports: {} },
    });
    context.globalThis.browser = {
        storage: { sync: syncStorage, local: localStorage },
    };

    const code = fs.readFileSync(path.join(root, 'public/bookmarks.js'), 'utf8');
    vm.runInContext(code, context, { filename: 'bookmarks.js' });
    const api = context.module.exports;

    assert.deepEqual(plain(api.parseFavouriteEntry('- [Solidot](https://www.solidot.org/)')), {
        name: 'Solidot',
        url: 'https://www.solidot.org/',
    });
    assert.equal(api.parseFavouriteEntry('ftp://example.com'), null);
    assert.equal(api.formatFavourite({ name: 'HN', url: 'https://news.ycombinator.com/' }), '[HN](https://news.ycombinator.com/)');
    assert.equal(api.preparedIcon('https://www.solidot.org/story'), 'site-icons/solidot.jpeg');

    const res = await api.saveFavouritesFromText(
        '[HN](https://news.ycombinator.com/)\nhttps://news.ycombinator.com/\nhttps://example.org/',
    );
    assert.deepEqual(plain(res), { ok: true });
    assert.equal(syncStorage.data.favourites.length, 2);
    assert.equal(syncStorage.data.favourites[0].id, 'id-hn');
    assert.equal(syncStorage.data.favourites[1].id, 'uuid-new-1');

    const bad = await api.saveFavouritesFromText('https://valid.example/\nnot a url');
    assert.deepEqual(plain(bad), { ok: false, lines: [2] });
});

test('content.js protects fallback wallpaper on empty url, picks best icon, and clears cache on permission removal', async () => {
    const syncStorage = createStorageMock({ favourites: [] });
    const localStorage = createStorageMock({
        background: { url: '', copyright: '', link: '', lastUpdateDate: new Date().toDateString() },
        favouriteIcons: { a: 'https://a.com/icon.png' },
    });
    const onChanged = createEventMock();
    const onAdded = createEventMock();
    const onRemoved = createEventMock();

    const body = createElement('body');
    const footerAnchor = createElement('a');
    footerAnchor.textContent = 'Default Caption';
    footerAnchor.href = 'https://default.example/';
    const container = createElement('div');
    const section = createElement('div');
    section.querySelector = (sel) => (sel === '.container' ? container : null);

    const context = vm.createContext({
        globalThis: {},
        crypto: { randomUUID: () => 'uuid-1' },
        URL,
        Map,
        Set,
        Promise,
        DOMParser: class {},
        fetch: async () => ({ ok: false }),
        document: {
            body,
            createElement,
            getElementById: (id) => (id === 'favourites' ? section : null),
            querySelector: (sel) => (sel === 'footer a' ? footerAnchor : null),
        },
    });
    context.globalThis.browser = {
        storage: { sync: syncStorage, local: localStorage, onChanged },
        runtime: { sendMessage: () => Promise.resolve() },
        tabs: { create: () => {} },
        permissions: {
            contains: async () => false,
            onAdded,
            onRemoved,
        },
    };

    vm.runInContext(fs.readFileSync(path.join(root, 'public/bookmarks.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(root, 'public/content.js'), 'utf8'), context);

    // Wait a tick for initial async calls
    await new Promise((r) => setTimeout(r, 20));

    // Empty url from defaultBackground() must NOT clobber fallback CSS background or footer
    context.onBackgroundUpdated({ url: '', copyright: '', link: '' });
    assert.equal(body.style.backgroundImage, undefined);
    assert.equal(footerAnchor.textContent, 'Default Caption');
    assert.equal(footerAnchor.href, 'https://default.example/');

    // Valid Bing payload updates background and footer safely
    context.onBackgroundUpdated({
        url: 'https://cn.bing.com/th?id=OHR.Test.jpg',
        copyright: 'Test Photo',
        link: 'https://www.bing.com/search?q=test',
    });
    assert.equal(body.style.backgroundImage, 'url("https://cn.bing.com/th?id=OHR.Test.jpg")');
    assert.equal(footerAnchor.textContent, 'Test Photo');
    assert.equal(footerAnchor.href, 'https://www.bing.com/search?q=test');

    // pickIcon prefers same-origin and apple-touch-icon, ignores malformed hrefs
    const fakeDoc = {
        querySelectorAll() {
            return [
                { getAttribute: (k) => (k === 'rel' ? 'icon' : 'https://cdn.other.com/fav.png') },
                { getAttribute: (k) => (k === 'rel' ? 'icon' : 'http://[invalid') },
                { getAttribute: (k) => (k === 'rel' ? 'apple-touch-icon' : '/apple-touch.png') },
            ];
        },
    };
    assert.equal(context.pickIcon(fakeDoc, 'https://example.com/page'), 'https://example.com/apple-touch.png');

    // Revoking permissions clears cached favouriteIcons
    await onRemoved.emit();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(localStorage.data.favouriteIcons, undefined);
});

test('popup.js deduplicates origins and requests optional host permissions synchronously on click', async () => {
    const syncStorage = createStorageMock({
        favourites: [
            { id: '1', url: 'https://a.com/one' },
            { id: '2', url: 'https://a.com/two' },
            { id: '3', url: 'https://b.org:8443/path' },
        ],
    });
    const localStorage = createStorageMock({
        favouriteIcons: { 1: 'https://a.com/favicon.ico' },
    });

    const elements = {
        urls: createElement('textarea'),
        message: createElement('p'),
        save: createElement('button'),
        grant: createElement('button'),
        hint: createElement('p'),
    };
    const requestedCalls = [];

    const context = vm.createContext({
        globalThis: {},
        crypto: { randomUUID: () => 'uuid-p' },
        URL,
        Set,
        Map,
        Promise,
        document: {
            getElementById: (id) => elements[id],
        },
    });
    context.globalThis.browser = {
        storage: { sync: syncStorage, local: localStorage },
        permissions: {
            contains: async () => false,
            request(req) {
                requestedCalls.push(req);
                return Promise.resolve(true);
            },
        },
    };

    vm.runInContext(fs.readFileSync(path.join(root, 'public/bookmarks.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(root, 'public/popup.js'), 'utf8'), context);
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(
        plain(context.originsIn('https://a.com/1\nhttps://a.com/2\ninvalid line\nhttp://c.net:8080/x')),
        ['https://a.com/*', 'http://c.net:8080/*'],
    );

    elements.grant.trigger('click');
    // request() must have been called synchronously inside click handler
    assert.deepEqual(plain(requestedCalls), [{ origins: ['https://a.com/*', 'https://b.org:8443/*'] }]);

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(localStorage.data.favouriteIcons, undefined);
});

test('background.js handles update message with sendResponse and ignores unknown messages', async () => {
    const localStorage = createStorageMock();
    const onInstalled = createEventMock();
    const onMessage = createEventMock();

    const context = vm.createContext({
        globalThis: {},
        Promise,
        Date,
        console,
        fetch: async () => ({
            ok: true,
            json: async () => ({
                images: [{
                    urlbase: '/th?id=OHR.Sample',
                    copyright: 'Sample Copyright',
                    copyrightlink: 'https://www.bing.com/sample',
                }],
            }),
        }),
    });
    context.globalThis.browser = {
        storage: { local: localStorage },
        runtime: { onInstalled, onMessage },
    };

    vm.runInContext(fs.readFileSync(path.join(root, 'public/background.js'), 'utf8'), context);

    const listener = onMessage.listeners[0];
    assert.equal(listener({ module: 'other' }, {}, () => {}), false);

    const response = await new Promise((resolve) => {
        const keepOpen = listener({ module: 'background', action: 'update' }, {}, resolve);
        assert.equal(keepOpen, true);
    });
    assert.deepEqual(plain(response), { ok: true });
    assert.match(localStorage.data.background.url, /^https:\/\/cn\.bing\.com\/th\?id=OHR\.Sample_UHD\.jpg/);
});

test('built Chromium and Firefox targets produce valid self-deploy manifests', () => {
    execFileSync(process.execPath, [path.join(root, 'index.js')], { cwd: root });

    const chromiumDir = path.join(root, 'dist/chromium');
    const chromiumManifest = JSON.parse(fs.readFileSync(path.join(chromiumDir, 'manifest.json'), 'utf8'));
    assert.equal(fs.existsSync(path.join(chromiumDir, 'index.html')), true);
    assert.equal(fs.existsSync(path.join(chromiumDir, 'style.css')), true);
    assert.equal(fs.existsSync(path.join(chromiumDir, 'style.css.map')), false);
    assert.equal(chromiumManifest.manifest_version, 3);
    assert.equal(chromiumManifest.background.service_worker, 'background.js');
    assert.equal(chromiumManifest.browser_specific_settings, undefined);
    assert.deepEqual(chromiumManifest.host_permissions, ['https://cn.bing.com/*']);
    assert.deepEqual(chromiumManifest.optional_host_permissions, ['http://*/*', 'https://*/*']);
    assert.deepEqual(chromiumManifest.permissions, ['storage']);

    const firefoxDir = path.join(root, 'dist/firefox');
    const firefoxManifest = JSON.parse(fs.readFileSync(path.join(firefoxDir, 'manifest.json'), 'utf8'));
    assert.equal(fs.existsSync(path.join(firefoxDir, 'index.html')), true);
    assert.equal(fs.existsSync(path.join(firefoxDir, 'style.css')), true);
    assert.equal(fs.existsSync(path.join(firefoxDir, 'style.css.map')), false);
    assert.equal(firefoxManifest.manifest_version, 3);
    assert.deepEqual(firefoxManifest.background.scripts, ['background.js']);
    assert.equal(firefoxManifest.background.service_worker, undefined);
    assert.equal(firefoxManifest.browser_specific_settings.gecko.id, 'plain-tab@ddrpa.cc');
    assert.equal(firefoxManifest.browser_specific_settings.gecko.strict_min_version, '128.0');
    assert.equal(firefoxManifest.browser_specific_settings.gecko.data_collection_permissions, undefined);
    assert.equal(firefoxManifest.browser_specific_settings.gecko_android, undefined);
});
