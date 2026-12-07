import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.setConfig({ testTimeout: 30_000 });
let browser: Browser;
let bundle: string;
const root = resolve(import.meta.dirname, "..");
const choices = Array.from({ length: 7 }, (_, index) => ({ id: `id-${index}`, slug: `thread-${index}`, category: ['work','home','health','money','creative','people','other'][index], title: `Thread ${index}`, nextAction: `Start action ${index}` }));

beforeAll(async () => {
  const built = await build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ResumePointCards } from './client/src/components/ResumePointCards';
      const root = createRoot(document.getElementById('root'));
      window.calls = []; window.captureCalls = 0; window.failStart = false; window.holdStart = false;
      window.renderCard = props => root.render(<ResumePointCards context={props.context} onMoveToCapture={() => window.captureCalls++} onStartDecision={props.noStart ? undefined : async input => {
        window.calls.push(input);
        if(window.holdStart) await new Promise(resolve => {window.releaseStart = resolve;});
        if(window.failStart) throw new Error('Not recorded — tap your choice to retry.');
      }} />);
    `, resolveDir: root, loader: "tsx" }, bundle: true, write: false, format: "iife", jsx: "automatic", alias: { "@": resolve(root, "client/src") }, define: { "process.env.NODE_ENV": '"test"' },
  });
  bundle = built.outputFiles[0].text;
  browser = await chromium.launch({ executablePath: existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined, args: ['--no-sandbox'] });
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function mount(count = 4, props: Record<string, unknown> = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  await page.route('https://decision.test/', route => route.fulfill({ contentType: 'text/html', body: '<html><body><div id="root"></div></body></html>' }));
  await page.goto('https://decision.test/');
  // Include the real global rules, especially the app-wide reduced-motion media query.
  await page.addStyleTag({content:readFileSync(resolve(root,'client/src/index.css'),'utf8').replace(/^@import .*;$/gm,'')});
  await page.addScriptTag({ content: bundle });
  await page.evaluate(props => (window as any).renderCard(props), { context: { nearestHardDate: null, choices: choices.slice(0, count) }, ...props });
  await page.getByRole('region', {name:'Resume Point',exact:true}).waitFor();
  return page;
}
const decide = (page: Page) => page.getByRole('button', {name:"Can't pick? Decide for me.",exact:true});
async function expand(page: Page) { await page.getByRole('button', {name:/^More threads/}).click(); }
async function pick(page: Page, random = 0) { await page.evaluate(value => { Math.random = () => value; }, random); await decide(page).click(); }
const calls = (page: Page) => page.evaluate(() => (window as any).calls);

describe('Resume Point Decide for Me real UI', () => {
  it('preserves the one-thread default, visible edit and no auto-trigger or outcome', async () => {
    const page = await mount();
    try { expect(await page.locator('[data-resume-thread]').count()).toBe(1); expect(await decide(page).count()).toBe(0); expect(await page.getByRole('link',{name:'Edit / All threads',exact:true}).isVisible()).toBe(true); expect(await calls(page)).toEqual([]); expect(await page.locator('[data-resume-pick]').count()).toBe(0); } finally { await page.close(); }
  });
  it('does not offer a chooser for empty, one-thread or two-thread cards', async () => {
    for (const count of [0,1,2]) { const page=await mount(count); try { if(count>1) await expand(page); expect(await decide(page).count()).toBe(0); expect(await calls(page)).toEqual([]); } finally { await page.close(); } }
  });
  it('offers the quiet Lucide control only for expanded identified choices with a start handler', async () => {
    const page=await mount(3); try { await expand(page); expect(await decide(page).isVisible()).toBe(true); expect(await decide(page).locator('svg.lucide-shuffle').count()).toBe(1); expect(await decide(page).getAttribute('class')).toContain('text-xs'); expect(await decide(page).getAttribute('class')).not.toContain('bg-primary'); } finally { await page.close(); }
    const noHandler=await mount(4,{noStart:true}); try { await expand(noHandler); expect(await decide(noHandler).count()).toBe(0); } finally { await noHandler.close(); }
  });
  it('draws only from the four visible card threads, never hidden context or tasks', async () => {
    const page=await mount(7); try { await expand(page); expect(await page.locator('[data-resume-thread]').count()).toBe(4); await pick(page,0.999); expect(await page.locator('[data-resume-pick]').getAttribute('data-resume-pick')).toBe('thread-3'); expect(await calls(page)).toEqual([]); await page.getByRole('button',{name:'Yes, start this',exact:true}).click(); const stored=await calls(page); expect(stored).toHaveLength(1); expect(stored[0]).toMatchObject({offeredSlugs:['thread-0','thread-1','thread-2','thread-3'],randomSlug:'thread-3',startedSlug:'thread-3',path:'random_pick'}); } finally { await page.close(); }
  });
  it('starts the random pick in one tap without a confirmation screen', async () => {
    const page=await mount(); try { await expand(page); await pick(page); await page.getByRole('button',{name:'Yes, start this',exact:true}).click(); expect((await calls(page))[0]).toMatchObject({startedSlug:'thread-0',path:'random_pick'}); expect(await page.getByRole('button',{name:/confirm|are you sure/i}).count()).toBe(0); } finally { await page.close(); }
  });
  it('reveals alternatives in one tap and starts the reached-for thread on its tap', async () => {
    const page=await mount(); try { await expand(page); await pick(page); await page.getByRole('button',{name:"Actually, I'd rather…",exact:true}).click(); expect(await page.locator('[data-resume-alternative]').count()).toBe(3); expect(await page.locator('[data-resume-alternative="thread-0"]').count()).toBe(0); expect(await calls(page)).toEqual([]); await page.locator('[data-resume-alternative="thread-2"]').click(); expect(await calls(page)).toHaveLength(1); expect((await calls(page))[0]).toMatchObject({randomSlug:'thread-0',startedSlug:'thread-2',path:'reached_for'}); } finally { await page.close(); }
  });
  it('reveals immediately with no animation under reduced motion', async () => {
    const page=await mount(); try { await page.emulateMedia({reducedMotion:'reduce'}); await expand(page); await pick(page); expect(await page.locator('[data-resume-pick]').isVisible()).toBe(true); const style=await page.locator('[data-resume-pick]').evaluate(element=>({animation:getComputedStyle(element).animationName,transition:getComputedStyle(element).transitionDuration})); expect(style.animation).toBe('none'); expect(style.transition).toBe('0s'); } finally { await page.close(); }
  });
  it('retains the gut choice and same event identity when a start fails and is retried', async () => {
    const page=await mount(); try { await expand(page); await pick(page); await page.getByRole('button',{name:"Actually, I'd rather…",exact:true}).click(); await page.evaluate(()=>{(window as any).failStart=true;}); await page.locator('[data-resume-alternative="thread-1"]').click(); await page.getByRole('alert').waitFor(); expect(await page.locator('[data-resume-alternative="thread-1"]').isEnabled()).toBe(true); await page.evaluate(()=>{(window as any).failStart=false;}); await page.locator('[data-resume-alternative="thread-1"]').click(); const saved=await calls(page); expect(saved).toHaveLength(2); expect(saved[0].decisionId).toBe(saved[1].decisionId); expect(saved[1].startedSlug).toBe('thread-1'); } finally { await page.close(); }
  });
  it('locks duplicate starts while a write is pending', async () => {
    const page=await mount(); try { await expand(page); await pick(page); await page.evaluate(()=>{(window as any).holdStart=true;}); await page.getByRole('button',{name:'Yes, start this',exact:true}).click(); expect(await page.getByRole('button',{name:'Yes, start this',exact:true}).isDisabled()).toBe(true); expect(await page.getByRole('button',{name:"Actually, I'd rather…",exact:true}).isDisabled()).toBe(true); expect(await calls(page)).toHaveLength(1); await page.evaluate(()=>{(window as any).releaseStart();}); } finally { await page.close(); }
  });
  it('drops a stale suggestion when the card snapshot changes, without recording anything', async () => {
    const page=await mount(); try { await expand(page); await pick(page); await page.evaluate(context=>(window as any).renderCard({context}),{nearestHardDate:null,choices:choices.slice(0,4).map(choice=>({...choice,nextAction:choice.nextAction+' changed'}))}); await page.waitForFunction(()=>!document.querySelector('[data-resume-pick]')); expect(await calls(page)).toEqual([]); expect(await decide(page).isVisible()).toBe(true); } finally { await page.close(); }
  });
});
