const ext = globalThis.browser ?? globalThis.chrome;

// optionalConverter should be a function that takes oldValue and changes to gets a newValue.
// otherwise, storage will be updated by Object.assign({}, oldValue, changes).
async function updateBrowserStorage(namespace, changes, optionalConverter) {
    const result = await ext.storage.local.get(namespace);
    const oldValue = result[namespace] ?? {};
    const newValue = optionalConverter === undefined
        ? Object.assign({}, oldValue, changes)
        : optionalConverter(oldValue, changes);
    return ext.storage.local.set({ [namespace]: newValue });
}

function defaultBackground() {
    return {
        url: '',
        copyright: '',
        link: '',
        // https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/StorageArea/set
        // It's generally not possible to store other types, such as Function, Date, RegExp, Set, Map, ArrayBuffer,
        // and so on. Some of these unsupported types will restore as an empty object, and some cause set() to
        // throw an error. The exact behavior here is browser-specific.
        lastUpdateDate: new Date(1970, 0, 1).toDateString(),
    };
}

// One write, and only when the key is missing, so install/update does not race with or wipe a cached image.
let storageReady = Promise.resolve();

function initializeLocalStorage() {
    storageReady = storageReady.then(async () => {
        const stored = await ext.storage.local.get('background');
        if (stored.background) {
            return;
        }
        await ext.storage.local.set({ background: defaultBackground() });
    }).catch((error) => {
        console.error(error);
    });
    return storageReady;
}

function getBackgroundImageFromAPI() {
    return fetch('https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&uhd=1&mkt=zh-CN')
        .then((response) => {
            if (!response.ok) {
                throw new Error(`Bing API HTTP ${response.status}`);
            }
            return response.json();
        })
        .then((res) => {
            const image = res?.images?.[0];
            if (!image?.urlbase) {
                throw new Error('Bing API returned no image');
            }
            const url = 'https://cn.bing.com' + image.urlbase + '_UHD.jpg&pid=hp&w=3840&h=2160&rs=1&c=4';
            const copyright = image.copyright || '';
            const link = image.copyrightlink || '';
            return { url, copyright, link };
        });
}

function updateBackgroundImage() {
    return getBackgroundImageFromAPI().then((payload) =>
        updateBrowserStorage('background', { ...payload, lastUpdateDate: new Date().toDateString() })
    );
}

ext.runtime.onInstalled.addListener(() => {
    initializeLocalStorage();
});

ext.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.module === 'background' && request?.action === 'update') {
        storageReady
            .then(() => updateBackgroundImage())
            .then(() => sendResponse({ ok: true }))
            .catch((error) => {
                console.error(error);
                sendResponse({ ok: false, error: error && error.message ? error.message : String(error) });
            });
        return true;
    }
    return false;
});
