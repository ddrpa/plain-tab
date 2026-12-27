function isHttpUrl(value) {
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function requestUpdateBackground() {
    Promise.resolve(ext.runtime.sendMessage({
        module: 'background',
        action: 'update',
    })).catch(() => {});
}

function onBackgroundUpdated(payload) {
    if (!payload) {
        return;
    }
    const { url, copyright, link } = payload;
    if (isHttpUrl(url)) {
        document.body.style.backgroundImage = `url("${url.replace(/["\\]/g, '\\$&')}")`;
    }
    const anchor = document.querySelector('footer a');
    if (anchor) {
        if (copyright) {
            anchor.textContent = copyright;
        }
        if (isHttpUrl(link)) {
            anchor.href = link;
        }
    }
}

async function isBackgroundFresh() {
    const { background } = await ext.storage.local.get('background');
    if (background?.lastUpdateDate === new Date().toDateString()) {
        return background;
    }
    throw new Error('stale');
}

function hostnameOf(value) {
    try {
        return new URL(value).hostname;
    } catch {
        return value;
    }
}

function pickIcon(doc, pageUrl) {
    const pageOrigin = new URL(pageUrl).origin;
    const icons = [];
    for (const link of doc.querySelectorAll('link[rel][href]')) {
        const rel = link.getAttribute('rel').toLowerCase();
        if (!rel.includes('icon')) {
            continue;
        }
        try {
            const iconUrl = new URL(link.getAttribute('href'), pageUrl);
            icons.push({
                url: iconUrl.href,
                sameOrigin: iconUrl.origin === pageOrigin,
                apple: rel.includes('apple-touch-icon'),
            });
        } catch {
            // Ignore malformed icon addresses declared by the page.
        }
    }
    icons.sort((a, b) => Number(b.sameOrigin) - Number(a.sameOrigin) || Number(b.apple) - Number(a.apple));
    return icons[0]?.url || '';
}

// Reading a site's homepage needs a host permission, which we only ask for when
// the user grants it from the popup. Without it we can still point an <img> at
// the conventional /favicon.ico — image loads are not gated by host permissions.
const originPermissions = new Map();

function canReadOrigin(origin) {
    if (!originPermissions.has(origin)) {
        originPermissions.set(origin, (async () => {
            try {
                return await ext.permissions.contains({ origins: [`${origin}/*`] });
            } catch {
                return false;
            }
        })());
    }
    return originPermissions.get(origin);
}

async function resolveIcon(pageUrl) {
    const page = new URL(pageUrl);
    const fallback = new URL('/favicon.ico', page.origin).href;
    if (!(await canReadOrigin(page.origin))) {
        return fallback;
    }
    try {
        const response = await fetch(page.origin + '/', { credentials: 'omit' });
        if (!response.ok) {
            return fallback;
        }
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return pickIcon(doc, response.url || page.origin) || fallback;
    } catch {
        return fallback;
    }
}

function showIcon(img, letter, url) {
    img.hidden = false;
    letter.hidden = true;
    img.src = url;
}

function hideIcon(img, letter) {
    img.hidden = true;
    letter.hidden = false;
    img.removeAttribute('src');
}

async function applyIcon(item, img, letter, cachedIcon, generation) {
    const useIcon = async (iconUrl) => {
        if (generation !== renderGeneration || !iconUrl) {
            return;
        }
        const current = await loadFavourites();
        if (generation !== renderGeneration || !current.some((entry) => entry.id === item.id)) {
            return;
        }
        img.addEventListener('load', () => rememberIcon(item.id, iconUrl), { once: true });
        img.addEventListener('error', () => hideIcon(img, letter), { once: true });
        showIcon(img, letter, iconUrl);
    };

    const prepared = preparedIcon(item.url);
    if (prepared) {
        img.addEventListener('error', async () => {
            hideIcon(img, letter);
            await useIcon(await resolveIcon(item.url));
        }, { once: true });
        showIcon(img, letter, prepared);
        return;
    }

    if (cachedIcon) {
        img.addEventListener('error', async () => {
            hideIcon(img, letter);
            await useIcon(await resolveIcon(item.url));
        }, { once: true });
        showIcon(img, letter, cachedIcon);
        return;
    }
    await useIcon(await resolveIcon(item.url));
}

let renderGeneration = 0;

async function renderFavourites() {
    const generation = ++renderGeneration;
    const section = document.getElementById('favourites');
    const container = section.querySelector('.container');
    const favourites = await loadFavourites();
    if (generation !== renderGeneration) {
        return;
    }
    container.replaceChildren();
    if (!favourites.length) {
        section.hidden = true;
        return;
    }
    section.hidden = false;
    const cache = await loadIconCache();
    if (generation !== renderGeneration) {
        return;
    }
    for (const item of favourites) {
        const card = document.createElement('div');
        card.className = 'item-card';

        const thumbnail = document.createElement('div');
        thumbnail.className = 'thumbnail';
        const letter = document.createElement('span');
        letter.className = 'letter';
        const hostname = hostnameOf(item.url);
        letter.textContent = hostname.slice(0, 1).toUpperCase();
        const img = document.createElement('img');
        img.alt = '';
        img.hidden = true;
        thumbnail.append(letter, img);

        const description = document.createElement('p');
        description.className = 'description';
        description.textContent = item.name || hostname;

        const website = document.createElement('p');
        website.className = 'website';
        website.textContent = item.url;

        card.append(thumbnail, description, website);
        card.addEventListener('click', () => {
            ext.tabs.create({ url: item.url, active: false });
        });
        container.append(card);
        applyIcon(item, img, letter, cache[item.id], generation);
    }
}

ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, 'background')) {
        onBackgroundUpdated(changes.background.newValue);
    }
    if (area === 'sync' && Object.prototype.hasOwnProperty.call(changes, 'favourites')) {
        renderFavourites();
    }
});

// Icons resolved before a grant are just the /favicon.ico guesses, so forget
// them and redraw once the user allows reading those sites.
ext.permissions?.onAdded?.addListener(() => {
    originPermissions.clear();
    ext.storage.local.remove('favouriteIcons').then(renderFavourites, () => {});
});

// When permissions are revoked from browser settings, drop cached icons so they
// fall back to /favicon.ico or the domain initial.
ext.permissions?.onRemoved?.addListener(() => {
    originPermissions.clear();
    ext.storage.local.remove('favouriteIcons').then(renderFavourites, () => {});
});

isBackgroundFresh().then(onBackgroundUpdated).catch(requestUpdateBackground);
renderFavourites();
