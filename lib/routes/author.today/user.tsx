import type { CheerioAPI } from 'cheerio';
import { load } from 'cheerio';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import { renderToString } from 'hono/jsx/dom/server';

import type { Data, DataItem, Route } from '@/types';
import cache from '@/utils/cache';
import ofetch from '@/utils/ofetch';
import { getRouteLimit } from '@/utils/route-limit';
import { parseDate } from '@/utils/time';

const baseUrl = 'https://author.today';

export const route: Route = {
    path: '/u/:user',
    categories: ['reading'],
    example: '/author.today/u/kornev',
    parameters: { user: 'Username, as it appears in the profile URL, e.g. `kornev` for `https://author.today/u/kornev`' },
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['author.today/u/:user', 'author.today/u/:user/posts', 'author.today/u/:user/works'],
            target: '/u/:user',
        },
    ],
    name: 'User',
    maintainers: ['synchrone'],
    handler,
    url: 'author.today',
    description: `Blog posts and works of a user in one feed. Every item has a \`post\`, \`ebook\` or \`audiobook\` category, so one kind can be selected with the common filter parameters:

| Content    | Example                                            |
| ---------- | -------------------------------------------------- |
| Blog posts | \`/author.today/u/kornev?filter_category=post\`      |
| All works  | \`/author.today/u/kornev?filterout_category=post\`   |
| E-books    | \`/author.today/u/kornev?filter_category=ebook\`     |
| Audiobooks | \`/author.today/u/kornev?filter_category=audiobook\` |`,
};

const fetchPost = (item: DataItem) =>
    cache.tryGet(item.link!, async () => {
        const response = await ofetch(item.link!);
        const $ = load(response);
        item.description = $('article.full-post .rich-content').html() ?? undefined;
        return item;
    });

const parsePosts = ($: CheerioAPI, author: string, limit?: number) => {
    const list = $('article.post')
        .toArray()
        .slice(0, limit)
        .map((element): DataItem => {
            const $post = $(element);
            const $title = $post.find('.post-title a');
            const [published, edited] = $post
                .find('time [data-time]')
                .toArray()
                .map((time) => parseDate($(time).attr('data-time')!));

            return {
                title: $title.text().trim(),
                link: new URL($title.attr('href')!, baseUrl).href,
                pubDate: published,
                updated: edited,
                category: [
                    'post',
                    ...$post
                        .find('.post-category a')
                        .toArray()
                        .map((category) => $(category).text().trim()),
                ],
                author,
            };
        });

    return Promise.all(list.map((item) => fetchPost(item)));
};

const parseWorks = ($: CheerioAPI, author: string) =>
    $('.book-row')
        .toArray()
        .map((element): DataItem => {
            const $work = $(element);
            const $title = $work.find('.book-title > a');
            const href = $title.attr('href')!;
            const cover = $work.find('.cover-image img').attr('src')?.replace(/\?.*$/, '?width=600');
            const genres = $work
                .find('.book-genres a')
                .toArray()
                .map((genre) => $(genre).text().trim());
            const published = $work.find('.book-details [data-time]:not([data-hint])').attr('data-time');
            const updated = $work.find('.book-details [data-time][data-hint]').attr('data-time');

            return {
                title: $title.text().trim(),
                link: new URL(href, baseUrl).href,
                description: renderToString(
                    <>
                        {cover ? <img src={cover} /> : null}
                        <p>{raw($work.find('.annotation').html()?.trim() ?? '')}</p>
                    </>
                ),
                pubDate: published ? parseDate(published) : undefined,
                updated: updated ? parseDate(updated) : undefined,
                category: [href.startsWith('/audiobook/') ? 'audiobook' : 'ebook', ...genres],
                author,
                image: cover,
            };
        });

async function handler(ctx: Context): Promise<Data> {
    const link = `${baseUrl}/u/${ctx.req.param('user')}`;
    const [postsPage, worksPage] = await Promise.all([ofetch(`${link}/posts`), ofetch(`${link}/works`, { query: { sorting: 'release' } })]);
    const $posts = load(postsPage);
    const $works = load(worksPage);
    const author = $posts('.profile-name h1').text().trim();
    const posts = await parsePosts($posts, author, getRouteLimit(ctx));

    return {
        title: `${author} - Блог и произведения`,
        link,
        image: $posts('.profile-avatar img').attr('src')?.split('?', 1)[0],
        language: 'ru',
        item: [...posts, ...parseWorks($works, author)],
    };
}
