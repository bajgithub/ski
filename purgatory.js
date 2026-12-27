// Purgatory Resort weather tracking
// Data source: the resort's own JSON feed, the same one their
// weather page loads at https://www.purgatory.ski/mountain/weather-conditions-webcams/
//
// The resort sits behind Cloudflare, which rejects direct browser
// fetches with a 403, so we try a chain of sources in order:
//   1. r.jina.ai reader (returns the JSON wrapped in markdown text)
//   2. allorigins.win CORS proxy (intermittent for this resort)
//   3. Direct fetch (works only if Cloudflare ever lets us through)
// The last successful payload is cached in localStorage so the page can
// still show something useful (and its age) when every source fails.

const WEATHER_URL = 'https://www.purgatory.ski/wp-content/uploads/sites/2/m-json/weather.json';
// Lifts & trails open percentages live in the resort page HTML itself (the
// donut charts' CSS keyframes), not in weather.json — so we also fetch that
// page and parse it.
const RESORT_PAGE_URL = 'https://www.purgatory.ski/mountain/weather-conditions-webcams/';
const JINA_PREFIX = 'https://r.jina.ai/';
const ALLORIGINS_PREFIX = 'https://api.allorigins.win/raw?url=';
const CACHE_KEY = 'purgatoryWeatherCache';
const REFRESH_INTERVAL_MS = 5 * 60 * 1000; // resort's own cache interval

async function fetchWithTimeout(url, timeoutMs = 15000, headers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { signal: controller.signal, headers });
        if (!response.ok) {
            throw new Error('HTTP ' + response.status);
        }
        return await response.text();
    } finally {
        clearTimeout(timer);
    }
}

// r.jina.ai wraps the payload in markdown like:
//   "Title:\n\nURL Source: ...\n\nMarkdown Content:\n{...json...}"
// so we extract the JSON object portion before parsing.
function extractJsonFromMarkdown(text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
        throw new Error('No JSON found in proxy response');
    }
    return text.slice(start, end + 1);
}

async function fetchWeather() {
    // Order matters: purgatory.ski is behind Cloudflare, so a direct
    // browser fetch is rejected with a 403 — it is kept last in case
    // that ever changes. jina reader is the reliable relay; allorigins
    // is a raw-JSON backup that is intermittent for this resort.
    const attempts = [
        {
            label: 'jina reader',
            run: async () => {
                const text = await fetchWithTimeout(JINA_PREFIX + WEATHER_URL, 30000);
                return JSON.parse(extractJsonFromMarkdown(text));
            }
        },
        {
            label: 'allorigins proxy',
            run: async () => {
                const proxied = ALLORIGINS_PREFIX + encodeURIComponent(WEATHER_URL);
                return JSON.parse(await fetchWithTimeout(proxied));
            }
        },
        {
            label: 'direct',
            run: async () => JSON.parse(await fetchWithTimeout(WEATHER_URL))
        }
    ];

    const errors = [];
    for (const attempt of attempts) {
        try {
            const data = await attempt.run();
            if (!data || typeof data.current_temperature !== 'number') {
                throw new Error('Unexpected data shape');
            }
            return { data, source: attempt.label };
        } catch (err) {
            errors.push(attempt.label + ': ' + err.message);
            console.warn('Purgatory weather fetch failed via ' + attempt.label, err);
        }
    }
    throw new Error(errors.join(' | '));
}

function saveCache(data, source, lifts) {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({
            fetchedAt: Date.now(),
            source,
            data,
            lifts: lifts || null
        }));
    } catch (e) {
        // localStorage may be unavailable (private mode); ignore.
    }
}

function loadCache() {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return null;
        const cached = JSON.parse(raw);
        if (cached && cached.data) return cached;
    } catch (e) {
        // ignore corrupt cache
    }
    return null;
}

function formatAge(timestamp) {
    const mins = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
    if (mins < 1) return 'just now';
    if (mins === 1) return '1 minute ago';
    if (mins < 60) return mins + ' minutes ago';
    const hours = Math.floor(mins / 60);
    if (hours === 1) return '1 hour ago';
    if (hours < 24) return hours + ' hours ago';
    const days = Math.floor(hours / 24);
    return days + (days === 1 ? ' day ago' : ' days ago');
}

function showStatusBanner(message, kind) {
    const banner = document.getElementById('status-banner');
    banner.textContent = message;
    banner.className = 'status-banner status-' + kind;
    banner.hidden = false;
}

function hideStatusBanner() {
    document.getElementById('status-banner').hidden = true;
}

function renderHero(data) {
    const hero = document.getElementById('weather-hero');
    hero.className = 'resort-hero';
    hero.innerHTML = `
        <div class="hero-main">
            <div class="hero-title">
                <h1>Purgatory Resort</h1>
                <p class="hero-location">Durango, Colorado &middot; San Juan Mountains</p>
            </div>
            <div class="hero-current">
                <img class="hero-icon" src="${data.icon}" alt="${data.current_weather}" onerror="this.style.display='none'">
                <div class="hero-temp">
                    <span class="temp-value">${data.current_temperature}&deg;F</span>
                    <span class="temp-conditions">${data.current_weather}</span>
                </div>
            </div>
        </div>
        <div class="hero-details">
            <div class="hero-detail">
                <span class="detail-label">High / Low</span>
                <span class="detail-value">${data.max_temp}&deg; / ${data.min_temp}&deg;</span>
            </div>
            <div class="hero-detail">
                <span class="detail-label">Wind</span>
                <span class="detail-value">${data.wind}</span>
            </div>
            <div class="hero-detail">
                <span class="detail-label">Report Updated</span>
                <span class="detail-value">${data.date}</span>
            </div>
        </div>
    `;
}

// The resort's feed does not guarantee the order of the snowfall rows, so
// we sort them before rendering: time windows in ascending order
// (24 Hr → 7 Day), then Season Total, then Base Depth last — the order
// the Sipapu page displays. Array#sort is stable, so rows with an
// unknown field type keep their relative order at the end.
const SNOWFALL_FIELD_ORDER = {
    '24 Hour': 0,
    '48 Hour': 1,
    '72 Hour': 2,
    '5 Day': 3,
    '1 Week': 4,
    'Season Total': 5,
    'Base': 6
};

function sortSnowfallRows(table) {
    return table.slice().sort((a, b) => {
        const rankA = SNOWFALL_FIELD_ORDER[a.field_type];
        const rankB = SNOWFALL_FIELD_ORDER[b.field_type];
        return (rankA != null ? rankA : 99) - (rankB != null ? rankB : 99);
    });
}

function renderSnowfall(data) {
    const section = document.getElementById('snowfall-section');
    const grid = document.getElementById('snowfall-grid');
    const table = data.conditions_table && data.conditions_table.table;
    if (!table || !table.length) {
        section.hidden = true;
        return;
    }
    grid.innerHTML = sortSnowfallRows(table).map(row => `
        <div class="snowfall-card${row.use_in_main_header ? ' snowfall-card-primary' : ''}">
            <span class="snowfall-value">${row.value || '&mdash;'}</span>
            <span class="snowfall-label">${row.label}</span>
        </div>
    `).join('');
    const updated = data.conditions_table.conditions_table_updated_at || data.conditions_table_updated;
    document.getElementById('snowfall-updated').textContent =
        updated ? 'Snowfall report updated: ' + updated : '';
    section.hidden = false;
}

function renderHourly(data) {
    const section = document.getElementById('hourly-section');
    const strip = document.getElementById('hourly-strip');
    if (!data.hourly || !data.hourly.length) {
        section.hidden = true;
        return;
    }
    strip.innerHTML = data.hourly.map(h => `
        <div class="hourly-card">
            <span class="hourly-time">${h.time}</span>
            <span class="hourly-temp">${h.temp}&deg;</span>
            <span class="hourly-details">${h.details}</span>
        </div>
    `).join('');
    section.hidden = false;
}

function formatSnowfall(inches, minInches, maxInches) {
    if (typeof inches !== 'number') return '&mdash;';
    if (typeof minInches === 'number' && typeof maxInches === 'number' && minInches !== maxInches) {
        return minInches + '&ndash;' + maxInches + '&quot;';
    }
    return inches + '&quot;';
}

function renderForecast(data) {
    const section = document.getElementById('forecast-section');
    const body = document.getElementById('forecast-body');
    if (!data.forecast || !data.forecast.length) {
        section.hidden = true;
        return;
    }
    body.innerHTML = data.forecast.map(day => {
        const dayIcon = day.day_conditions_icon_url
            ? `<img class="forecast-icon" src="${day.day_conditions_icon_url}" alt="${day.day_forecast || ''}" onerror="this.style.display='none'">`
            : '';
        const nightIcon = day.night_conditions_icon_url
            ? `<img class="forecast-icon" src="${day.night_conditions_icon_url}" alt="${day.night_forecast || ''}" onerror="this.style.display='none'">`
            : '';
        const tempRange = (day.temp_min != null && day.temp_max != null)
            ? day.temp_max + '&deg; / ' + day.temp_min + '&deg;'
            : '&mdash;';
        return `
            <tr>
                <td class="forecast-day">${day.day}</td>
                <td>${dayIcon}<span class="forecast-conditions">${day.day_forecast || '&mdash;'}</span></td>
                <td>${formatSnowfall(day.day_precip_snow, day.day_precip_snow_min, day.day_precip_snow_max)}</td>
                <td>${tempRange}</td>
                <td>${nightIcon}<span class="forecast-conditions">${day.night_forecast || '&mdash;'}</span></td>
                <td>${formatSnowfall(day.night_precip_snow, day.night_precip_snow_min, day.night_precip_snow_max)}</td>
            </tr>
        `;
    }).join('');
    section.hidden = false;
}

function renderAttribution(data) {
    const section = document.getElementById('attribution-section');
    const attr = data.attribution;
    if (!attr) {
        section.hidden = true;
        return;
    }
    document.getElementById('attribution-text').textContent = attr.description || '';
    const link = document.getElementById('attribution-link');
    link.href = attr.link_url || '#';
    link.textContent = attr.link_text || 'View Snow Report';
    section.hidden = false;
}

// The resort page animates its donut charts with CSS @keyframes rules that
// encode the open percentage, e.g.
//   @keyframes m-open-trails-donut-donut1 { ... 100% {stroke-dasharray: 80.01 20;} }
//   @keyframes m-open-lift-donut-donut1  { ... 100% {stroke-dasharray: 75.01 25;} }
// The value is round(open/total * 100) + 0.01, so we recover the rounded
// open percentage. The jina reader (X-Return-Format: html) strips the SVG
// <tspan> counts but keeps these <style> blocks, and the keyframes are also
// present in the raw page HTML — so this parser works on every source.
function parseDonutPercentages(html) {
    const pct = (kind) => {
        const m = html.match(new RegExp(
            '@keyframes\\s+m-open-' + kind + '-donut[^{]*\\{[\\s\\S]*?100%\\s*\\{stroke-dasharray:\\s*([\\d.]+)'
        ));
        return m ? Math.round(parseFloat(m[1])) : null;
    };
    const trails = pct('trails');
    const lifts = pct('lift');
    if (trails == null && lifts == null) return null;
    return { trails, lifts };
}

// Fetch the resort page HTML and parse the donut percentages. The jina
// reader with X-Return-Format: html returns the page in ~0.6s and is the
// most reliable source, so it is tried first; allorigins and a direct fetch
// are kept as fallbacks (the keyframes they return parse identically).
// Never throws — returns null when every source fails.
async function fetchLiftsTrails() {
    const attempts = [
        {
            label: 'jina reader (html)',
            run: async () => fetchWithTimeout(
                JINA_PREFIX + RESORT_PAGE_URL, 30000,
                { 'X-Return-Format': 'html' })
        },
        {
            label: 'allorigins proxy',
            run: async () => fetchWithTimeout(
                ALLORIGINS_PREFIX + encodeURIComponent(RESORT_PAGE_URL), 30000)
        },
        {
            label: 'direct',
            run: async () => fetchWithTimeout(RESORT_PAGE_URL)
        }
    ];
    for (const attempt of attempts) {
        try {
            const html = await attempt.run();
            const pct = parseDonutPercentages(html);
            if (pct) return pct;
            throw new Error('No donut percentages found in page');
        } catch (err) {
            console.warn('Purgatory lifts/trails fetch failed via ' + attempt.label, err);
        }
    }
    return null;
}

function renderLiftsTrails(lifts, data) {
    const section = document.getElementById('lifts-section');
    // lifts is { trails: <percent>, lifts: <percent> }; a missing or legacy
    // (non-numeric) value hides that card, and a fully empty lifts object
    // hides the whole section.
    if (!lifts || (typeof lifts.trails !== 'number' && typeof lifts.lifts !== 'number')) {
        section.hidden = true;
        return;
    }
    const card = (label, pct) => (typeof pct === 'number')
        ? `<div class="snowfall-card snowfall-card-primary">
                <span class="snowfall-value">${pct}%</span>
                <span class="snowfall-label">${label}</span>
            </div>`
        : '';
    document.getElementById('lifts-grid').innerHTML =
        card('Trails Open', lifts.trails) + card('Lifts Open', lifts.lifts);
    const updated = data && data.lifts_trails_page_updated;
    document.getElementById('lifts-updated').textContent =
        updated ? 'Lifts & trails updated: ' + updated : '';
    section.hidden = false;
}

function renderAll(data, lifts) {
    renderHero(data);
    renderSnowfall(data);
    renderLiftsTrails(lifts, data);
    renderHourly(data);
    renderForecast(data);
    renderAttribution(data);
}

function renderCached(cached) {
    renderAll(cached.data, cached.lifts);
    showStatusBanner(
        'Showing cached data from ' + formatAge(cached.fetchedAt) +
        ' — all live sources are currently unreachable.',
        'warning'
    );
}

async function loadWeather() {
    // Fetch weather JSON and the resort page (for lifts/trails counts)
    // in parallel. The weather sections render as soon as the JSON
    // arrives; the (slower) lifts/trails page fetch is patched in when
    // it settles, so a slow or failing proxy never delays the page.
    const liftsPromise = fetchLiftsTrails();
    try {
        const { data, source } = await fetchWeather();
        renderHero(data);
        renderSnowfall(data);
        renderHourly(data);
        renderForecast(data);
        renderAttribution(data);
        renderLiftsTrails(null, data);
        saveCache(data, source, null);
        if (source === 'direct') {
            hideStatusBanner();
        } else {
            showStatusBanner(
                'Live snow report — loaded through a browser-friendly relay (' + source + '). ' +
                'This is normal: the resort server does not allow direct browser requests.',
                'info'
            );
        }
        // Patch the lifts/trails counts in as soon as they arrive.
        liftsPromise.then(function (lifts) {
            if (!lifts) return;
            renderLiftsTrails(lifts, data);
            saveCache(data, source, lifts);
        });
    } catch (err) {
        console.error('Purgatory weather load failed:', err.message);
        const cached = loadCache();
        if (cached) {
            renderCached(cached);
        } else {
            showStatusBanner(
                'Could not load Purgatory weather data: ' + err.message +
                '. Please try again later.',
                'error'
            );
        }
    }
}

document.addEventListener('DOMContentLoaded', function () {
    loadWeather();
    setInterval(loadWeather, REFRESH_INTERVAL_MS);
});