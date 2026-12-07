import { chromium, expect as baseExpect } from '@playwright/test';
import { SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { getDb, upsertUser, getUserByOpenId, upsertUserProfile, deleteAllUserData, createThread, addDurableTask } from '../server/db';
import { users, continuityEvents } from '../drizzle/schema';
import { eq, and } from 'drizzle-orm';
import { COOKIE_NAME } from '../shared/const';

const expect = baseExpect.configure({timeout:30_000});
const base = process.env.DECIDE_VERIFY_BASE || 'http://localhost:3001';
const tag = `DECIDE-ROUNDTRIP-${Date.now()}`;
const openId = `decide-verification-${randomUUID()}`;
const out = '/home/ubuntu/continuary-decide-verification';
await mkdir(out, {recursive:true});
let memberId: number | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: Record<string, unknown> = {tag,base,realPhoneVerified:false};
try {
  await upsertUser({openId,name:'Decision Verification',email:`${openId}@example.invalid`,role:'user'});
  const member=await getUserByOpenId(openId);
  if(!member) throw new Error('Disposable verification member unavailable');
  memberId=member.id;
  const db=await getDb();
  if(!db) throw new Error('Database unavailable');
  await db.update(users).set({hasRedeemedInvite:true,createdAt:new Date(Date.now()-15*86400000)}).where(eq(users.id,memberId));
  await upsertUserProfile({userId:memberId,createdAt:new Date(Date.now()-15*86400000),timezone:'America/Los_Angeles',onboardingCompleted:true,aiConsentGiven:true,firstEngagementInviteSeen:true,seenAbout:true});
  const cookie=await new SignJWT({openId,appId:process.env.VITE_APP_ID,name:'Decision Verification'}).setProtectedHeader({alg:'HS256',typ:'JWT'}).setExpirationTime('1h').setJti(randomUUID()).sign(new TextEncoder().encode(process.env.JWT_SECRET));
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
  const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'America/Los_Angeles',colorScheme:'dark',serviceWorkers:'block'});
  await context.addCookies([{name:COOKIE_NAME,value:cookie,url:base,httpOnly:true,secure:base.startsWith('https'),sameSite:'Lax'}]);
  await context.addInitScript(()=>{sessionStorage.setItem('trial_banner_dismissed','1');localStorage.setItem('continuary-splash-seen','1');});
  const page=await context.newPage();
  const cdp=await context.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  page.on('pageerror',err=>{checks.pageError=err.message;console.log('PAGE ERROR',err.message);});
  await page.goto(`${base}/resume-point`,{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('heading',{name:'Resume Point',exact:true})).toBeVisible();
  const titles: string[]=[];
  for(const [index,category] of ['work','home','health','money'].entries()) {
    const title=`${tag} ${category}`;
    titles.push(title);
    await page.getByRole('button',{name:'Add',exact:true}).click();
    await page.getByPlaceholder('Thread title',{exact:true}).fill(title);
    await page.getByPlaceholder('Where this stands — one or two sentences',{exact:true}).fill(`A uniquely tagged saved thread ${index}.`);
    await page.getByPlaceholder('Exactly one next action',{exact:true}).fill(`Open the ${tag} ${category} note`);
    await page.locator('select').selectOption(category);
    await page.getByRole('button',{name:'Save Resume Point',exact:true}).click();
    await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
  }
  checks.threadCreateSaveHardReloadReadback=true;
  // Deliberately extra items: one full-list thread outside the category card, one parked thread and a task.
  const now=new Date();
  for(const [slug,category,parked] of [['zz-extra-full-list','work',false],['zz-parked-thread','creative',true]] as const) {
    await createThread({id:randomUUID(),userId:memberId,slug,title:`ZZ ${tag} excluded`,state:'Fixture only.',nextAction:'Open the excluded note',category,parked,order:100,hardDate:null,hardDateLabel:null,touchedAt:now,source:'app',version:1,createdAt:now,updatedAt:now});
  }
  const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  await addDurableTask({userId:memberId,planDate:localDate,scheduledDate:localDate,projection:'today',origin:'decide.temporary_fixture',task:{id:randomUUID(),title:`${tag} task NOT a thread`,done:false,isUserAdded:true}});
  const home=async()=>{
    await page.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
    const gate=page.getByRole('button',{name:'Show full dashboard',exact:true});
    const card=page.getByRole('region',{name:'Resume Point',exact:true});
    await expect(card.or(gate).first()).toBeVisible({timeout:30000});
    if(await gate.isVisible()) await gate.click();
    await expect(card.locator('[data-resume-thread]')).toHaveCount(1);
    await expect(card.getByRole('button',{name:"Can't pick? Decide for me.",exact:true})).toHaveCount(0);
    await card.getByRole('button',{name:'More threads (3)',exact:true}).click();
    await expect(card.locator('[data-resume-thread]')).toHaveCount(4);
    const offered=await card.locator('[data-resume-thread]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-resume-thread')));
    if(offered.includes('zz-extra-full-list')||offered.includes('zz-parked-thread')) throw new Error('Out-of-card thread included');
    return card;
  };
  const eventRows=async()=>db.select().from(continuityEvents).where(and(eq(continuityEvents.userId,memberId!),eq(continuityEvents.eventType,'decide_for_me_started')));
  let card=await home();
  checks.onlyDisplayedCardPool=true;
  await card.getByRole('button',{name:"Can't pick? Decide for me.",exact:true}).click();
  const randomSlug=await card.locator('[data-resume-pick]').getAttribute('data-resume-pick');
  checks.noEventOnRandomReveal=(await eventRows()).length===0;
  if(!checks.noEventOnRandomReveal) throw new Error('Reveal wrote an outcome before starting');
  await card.getByRole('button',{name:'Yes, start this',exact:true}).click();
  await expect(page.locator(`[data-selected-thread="${randomSlug}"]`)).toBeVisible({timeout:15000});
  await expect(page.locator('[data-selected-thread] article')).toHaveCount(1);
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.locator(`[data-selected-thread="${randomSlug}"]`)).toBeVisible();
  checks.randomPickDirectThreadAndReload=true;
  card=await home();
  await page.emulateMedia({reducedMotion:'reduce'});
  await card.getByRole('button',{name:"Can't pick? Decide for me.",exact:true}).click();
  checks.reducedMotionNoAnimation=await card.locator('[data-resume-pick]').evaluate(node=>getComputedStyle(node).animationName==='none'&&getComputedStyle(node).transitionDuration==='0s');
  if(!checks.reducedMotionNoAnimation) throw new Error('Reduced-motion reveal animated');
  const secondRandom=await card.locator('[data-resume-pick]').getAttribute('data-resume-pick');
  await card.getByRole('button',{name:"Actually, I'd rather…",exact:true}).click();
  await expect(card.locator('[data-resume-alternative]')).toHaveCount(3);
  const alternate=card.locator('[data-resume-alternative]').first();
  const reachedSlug=await alternate.getAttribute('data-resume-alternative');
  if(reachedSlug===secondRandom) throw new Error('Random pick offered as alternate');
  await page.screenshot({path:`${out}/gut-check-desktop.png`});
  await alternate.click();
  await expect(page.locator(`[data-selected-thread="${reachedSlug}"]`)).toBeVisible({timeout:15000});
  await expect(page.locator('[data-selected-thread] article')).toHaveCount(1);
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.locator(`[data-selected-thread="${reachedSlug}"]`)).toBeVisible();
  checks.reachedForDirectThreadAndReload=true;
  const events=await eventRows();
  if(events.length!==2) throw new Error(`Expected 2 actual starts, got ${events.length}`);
  const metadata=events.map(event=>JSON.parse(event.metadata!));
  checks.durableBothPaths=metadata.some(record=>record.path==='random_pick')&&metadata.some(record=>record.path==='reached_for');
  if(!checks.durableBothPaths) throw new Error('Missing a durable path');
  await page.goto(`${base}/evidence`,{waitUntil:'domcontentloaded'});
  await page.reload({waitUntil:'domcontentloaded'});
  const evidence=page.getByTestId('resume-decision-evidence');
  await expect(evidence).toBeVisible({timeout:30000});
  await expect(evidence.locator('article')).toHaveCount(2);
  await expect(evidence.getByText('Took the random pick',{exact:false})).toBeVisible();
  await expect(evidence.getByText('Chose the thread you reached for',{exact:false})).toBeVisible();
  for(const event of events) await expect(evidence.locator(`[data-decision-event="${JSON.parse(event.metadata!).decisionId}"]`)).toBeVisible();
  checks.evidenceBothPathsVisibleAfterHardReload=true;
  // Follow the exact persisted slug, not a title guess.
  await evidence.locator(`a[href="/resume-point?thread=${reachedSlug}"]`).first().click();
  await expect(page.locator(`[data-selected-thread="${reachedSlug}"]`)).toBeVisible();
  checks.evidenceLinkReopensChosenThread=true;
  await page.setViewportSize({width:390,height:844});
  card=await home();
  await card.getByRole('button',{name:"Can't pick? Decide for me.",exact:true}).click();
  await card.getByRole('button',{name:"Actually, I'd rather…",exact:true}).click();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({path:`${out}/gut-check-mobile.png`});
  checks.mobileOverflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
  if(checks.mobileOverflow) throw new Error('Mobile overflow');
  await card.locator('[data-resume-alternative]').first().click();
  await expect(page.locator('[data-selected-thread]')).toBeVisible();
  checks.mobileReachedForDirectThread=true;
  checks.bundle=await page.evaluate(()=>Array.from(document.scripts).map(script=>script.src).filter(src=>src.includes('/assets/index-')));
  await writeFile(`${out}/result.json`,JSON.stringify(checks,null,2));
  console.log(JSON.stringify(checks,null,2));
} catch(error) {
  checks.error=String(error);
  const page=browser?.contexts()[0]?.pages()[0];
  if(page) {await page.screenshot({path:`${out}/failure.png`}).catch(()=>{});await writeFile(`${out}/failure-text.txt`,await page.locator('body').innerText().catch(()=>''));}
  await writeFile(`${out}/result.json`,JSON.stringify(checks,null,2));
  console.error(error);process.exitCode=1;
} finally {
  await browser?.close();
  if(memberId) {await deleteAllUserData(memberId);console.log('Deleted disposable verification member and all records');}
}
process.exit(process.exitCode||0);
