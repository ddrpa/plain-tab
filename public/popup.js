const urls = document.getElementById('urls');
const message = document.getElementById('message');
const save = document.getElementById('save');
const grant = document.getElementById('grant');
const hint = document.getElementById('hint');

function setMessage(text, isError) {
    message.textContent = text;
    message.classList.toggle('error', Boolean(isError));
}

function setHint(text) {
    hint.textContent = text;
}

// Every distinct origin currently listed in the textarea, as match patterns.
function originsIn(text) {
    const origins = new Set();
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) {
            continue;
        }
        const entry = parseFavouriteEntry(line);
        if (!entry) {
            continue;
        }
        origins.add(`${new URL(entry.url).origin}/*`);
    }
    return [...origins];
}

async function refreshGrant() {
    const origins = originsIn(urls.value);
    if (!origins.length) {
        grant.hidden = true;
        setHint('');
        return;
    }
    const granted = await ext.permissions.contains({ origins }).catch(() => false);
    grant.hidden = granted;
    setHint(
        granted
            ? `已允许读取这 ${origins.length} 个站点的图标，可在浏览器的扩展详情页撤销。`
            : '图标先按 /favicon.ico 推测。允许读取站点首页，能找到网站自己声明的图标。',
    );
}

async function fillEditor() {
    const favourites = await loadFavourites();
    urls.value = favourites.map(formatFavourite).join('\n');
    await refreshGrant();
}

save.addEventListener('click', async () => {
    save.disabled = true;
    const result = await saveFavouritesFromText(urls.value);
    save.disabled = false;
    if (result.ok) {
        setMessage('已保存', false);
        await refreshGrant();
        return;
    }
    if (result.lines) {
        setMessage(`第 ${result.lines.join('、')} 行不是有效的网址或 Markdown 链接`, true);
        return;
    }
    setMessage(`保存失败：${result.message}`, true);
});

// permissions.request() only counts as a user gesture until the handler yields,
// so nothing may be awaited before the call.
grant.addEventListener('click', () => {
    const origins = originsIn(urls.value);
    if (!origins.length) {
        return;
    }
    grant.disabled = true;
    Promise.resolve(ext.permissions.request({ origins }))
        .then(async (granted) => {
            if (!granted) {
                setHint('没有授权，图标继续按 /favicon.ico 推测。');
                return;
            }
            // Drop the guessed icons so the new tab page resolves them again.
            await ext.storage.local.remove('favouriteIcons');
            await refreshGrant();
        })
        .catch((error) => {
            setMessage(`授权失败：${error.message}`, true);
        })
        .finally(() => {
            grant.disabled = false;
        });
});

fillEditor().catch((error) => {
    setMessage(`读取失败：${error.message}`, true);
});
