const path = require('path');
const fs = require('fs');
const pug = require('pug');
const sass = require('sass');

const root = __dirname;
const distDir = path.join(root, 'dist');
const publicDir = path.join(root, 'public');
const pkg = require(path.join(root, 'package.json'));

const TARGETS = {
    chromium: {
        label: 'Chromium (Chrome / Edge / Brave)',
        patch(manifest) {
            delete manifest.browser_specific_settings;
            return manifest;
        },
        check(manifest) {
            if (!manifest.background?.service_worker) return '缺少 background.service_worker';
            if (manifest.browser_specific_settings) return '不应该包含 browser_specific_settings';
            return null;
        },
    },
    firefox: {
        label: 'Firefox',
        patch(manifest) {
            const { service_worker, type } = manifest.background ?? {};
            manifest.background = { scripts: [service_worker ?? 'background.js'] };
            if (type) manifest.background.type = type;
            if (!manifest.browser_specific_settings?.gecko?.id) {
                fail('manifest.json 缺少 browser_specific_settings.gecko.id，Firefox 本地同步与安装需要固定 ID');
            }
            return manifest;
        },
        check(manifest) {
            if (!manifest.background?.scripts?.length) return '缺少 background.scripts';
            if (manifest.background.service_worker) return 'Firefox 不认 background.service_worker';
            if (!manifest.browser_specific_settings?.gecko?.id) return '缺少 browser_specific_settings.gecko.id';
            return null;
        },
    },
};

function fail(message) {
    console.error(`\n✗ ${message}\n`);
    process.exit(1);
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        fail(`${path.relative(root, file)} 不是合法的 JSON：${error.message}`);
    }
}

function referencedFiles(manifest) {
    const files = new Set();
    const collect = (value) => {
        if (typeof value === 'string' && /\.(html|js|css|png|jpe?g|webp|svg|ico|json)$/i.test(value)) {
            files.add(value);
        }
    };
    for (const icon of Object.values(manifest.icons ?? {})) collect(icon);
    for (const icon of Object.values(manifest.action?.default_icon ?? {})) collect(icon);
    collect(manifest.action?.default_popup);
    collect(manifest.background?.service_worker);
    collect(manifest.background?.page);
    (manifest.background?.scripts ?? []).forEach(collect);
    for (const page of Object.values(manifest.chrome_url_overrides ?? {})) collect(page);
    for (const script of manifest.content_scripts ?? []) {
        (script.js ?? []).forEach(collect);
        (script.css ?? []).forEach(collect);
    }
    if (manifest.default_locale) collect(`_locales/${manifest.default_locale}/messages.json`);
    return files;
}

function validate(manifest, dir, target) {
    const required = {
        manifest_version: (value) => value === 2 || value === 3,
        name: (value) => typeof value === 'string' && value.length > 0,
        version: (value) => typeof value === 'string' && /^\d+(\.\d+){0,3}$/.test(value),
        description: (value) => typeof value === 'string' && value.length > 0,
    };
    for (const [key, check] of Object.entries(required)) {
        if (!check(manifest[key])) fail(`[${target}] manifest.json 缺少或写错了 "${key}"`);
    }
    if (manifest.version !== pkg.version) {
        fail(`[${target}] manifest version ${manifest.version} 与 package.json 的 ${pkg.version} 不一致`);
    }

    const missing = [...referencedFiles(manifest)].filter((file) => !fs.existsSync(path.join(dir, file)));
    if (missing.length) fail(`[${target}] manifest.json 引用了不存在的文件：${missing.join(', ')}`);

    if (manifest.default_locale) {
        const localeDir = path.join(dir, '_locales');
        const locales = fs.existsSync(localeDir) ? fs.readdirSync(localeDir) : [];
        if (!locales.length) fail(`[${target}] 声明了 default_locale，但 _locales 是空的`);
        const keys = [manifest.name, manifest.description, manifest.action?.default_title]
            .filter((value) => typeof value === 'string' && value.startsWith('__MSG_'))
            .map((value) => value.slice(6, -2));
        for (const locale of locales) {
            const messages = readJson(path.join(localeDir, locale, 'messages.json'));
            const absent = keys.filter((key) => !messages[key]?.message);
            if (absent.length) fail(`[${target}] _locales/${locale}/messages.json 缺少：${absent.join(', ')}`);
        }
    }

    const problem = TARGETS[target].check(manifest);
    if (problem) fail(`[${target}] ${problem}`);
}

function parseArgs(argv) {
    const targets = [];
    for (const arg of argv) {
        if (arg.startsWith('-')) {
            fail(`未知参数 "${arg}"，可选目标：${Object.keys(TARGETS).join(', ')}`);
        }
        if (!TARGETS[arg]) {
            fail(`未知目标 "${arg}"，可选：${Object.keys(TARGETS).join(', ')}`);
        }
        if (!targets.includes(arg)) {
            targets.push(arg);
        }
    }
    return {
        targets: targets.length ? targets : Object.keys(TARGETS),
        buildAll: targets.length === 0,
    };
}

const { targets, buildAll } = parseArgs(process.argv.slice(2));

if (buildAll) {
    fs.rmSync(distDir, { recursive: true, force: true });
}
fs.mkdirSync(distDir, { recursive: true });

const compiledCss = sass.compile(path.join(root, 'style.scss'), { style: 'expanded', sourceMap: false }).css + '\n';
const compiledHtml = pug.compileFile(path.join(root, 'index.pug'))();
const baseManifest = readJson(path.join(publicDir, 'manifest.json'));

const outputs = [];
for (const target of targets) {
    const targetDir = path.join(distDir, target);
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.cpSync(publicDir, targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'style.css'), compiledCss);
    fs.writeFileSync(path.join(targetDir, 'index.html'), compiledHtml);

    const manifest = TARGETS[target].patch(structuredClone(baseManifest));
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 4) + '\n');
    validate(manifest, targetDir, target);

    outputs.push({ target, label: TARGETS[target].label, targetDir });
}

for (const { label, targetDir } of outputs) {
    console.log(`✓ ${path.relative(root, targetDir)}/  (${label})`);
}
