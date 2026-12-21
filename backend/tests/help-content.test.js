/**
 * Developer → Help content: FAQs and What's new edited in the app (the files are the starting set),
 * the first-login tour, and the help bot's numbers (👍 / 👎, "couldn't help", questions people
 * chose to send).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let HelpFaq;
let WhatsNew;
let HelpQuestion;
let WhatsAppAiRun;
let resetHelpContentCache;
let aiProviders;
let developer;
let exec;
let fieldExec;
let answer;

const questionsOf = (groups) => groups.flatMap((group) => group.questions);

before(async () => {
  server = await startTestServer({ env: { ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000' } });
  ({ HelpFaq, WhatsNew, HelpQuestion } = await import('#modules/help/help-content.model.js'));
  ({ WhatsAppAiRun } = await import('#modules/whatsapp/ai/ai.model.js'));
  ({ resetHelpContentCache } = await import('#modules/help/help-content.js'));
  ({ aiProviders } = await import('#modules/whatsapp/ai/ai.providers.js'));
  mock.method(aiProviders, 'run', async () => ({
    text: answer,
    refused: false,
    usage: { input: 500, cachedInput: 0, cacheWrite: 0, output: 30 },
  }));
  developer = await server.signedIn({ role: 'developer', name: 'Dev Demo' });
  exec = await server.signedIn({ role: 'sales-exec', name: 'Ravi Content' });
  fieldExec = await server.signedIn({ role: 'field-exec', name: 'Farhan Content' });
});
after(() => server.stop());
beforeEach(() => {
  answer = 'Open the lead and press **Transfer**.';
});

describe('FAQs edited in the app', () => {
  it('starts from help-faq.md and lets only the Developer edit', async () => {
    const res = await developer.api.get('/help/manage/faq').expect(200);
    assert.ok(res.body.data.items.length > 20, 'the file questions are in the database');
    assert.ok(res.body.data.items.every((item) => item.fromFile));
    assert.ok(res.body.data.groups.some((group) => group.key === 'leads'));
    await exec.api.get('/help/manage/faq').expect(403);
    await exec.api
      .post('/help/manage/faq', { group: 'leads', question: 'Sneaky?', answer: 'No.' })
      .expect(403);
  });

  it('adds, edits, hides and moves questions; the Help page and the bot follow', async () => {
    // A new question only for field staff.
    const res = await developer.api
      .post('/help/manage/faq', {
        group: 'visits',
        question: 'How do I add a new shop?',
        answer: 'Open Dealers and press Add dealer.',
        permissions: ['visit.field'],
      })
      .expect(201);
    const added = res.body.data.item;
    assert.ok(!added.fromFile);
    let forField = questionsOf((await fieldExec.api.get('/help/faq').expect(200)).body.data.groups);
    assert.ok(forField.some((item) => item.question === 'How do I add a new shop?'));
    const forExec = questionsOf((await exec.api.get('/help/faq').expect(200)).body.data.groups);
    assert.ok(!forExec.some((item) => item.question === 'How do I add a new shop?'));

    // Edit it; unknown permissions and groups are refused.
    await developer.api
      .patch(`/help/manage/faq/${added.id}`, { permissions: ['not.a.permission'] })
      .expect(400);
    await developer.api.patch(`/help/manage/faq/${added.id}`, { group: 'nope' }).expect(400);
    await developer.api
      .patch(`/help/manage/faq/${added.id}`, { answer: 'Open Dealers, press Add dealer, fill the form.' })
      .expect(200);
    forField = questionsOf((await fieldExec.api.get('/help/faq').expect(200)).body.data.groups);
    assert.match(forField.find((item) => item.id === added.id).answer, /fill the form/);

    // Move it to the top of its group.
    const visits = () =>
      developer.api
        .get('/help/manage/faq')
        .then((reply) => reply.body.data.items.filter((item) => item.group === 'visits'));
    const before = (await visits()).length;
    for (let step = 0; step < before; step += 1) {
      await developer.api.post(`/help/manage/faq/${added.id}/move`, { direction: 'up' }).expect(200);
    }
    assert.equal((await visits())[0].id, added.id);

    // Hide a question from the file: gone from the page, and not added back from the file.
    const fromFile = (await visits()).find((item) => item.fromFile);
    await developer.api.patch(`/help/manage/faq/${fromFile.id}`, { hidden: true }).expect(200);
    resetHelpContentCache();
    forField = questionsOf((await fieldExec.api.get('/help/faq').expect(200)).body.data.groups);
    assert.ok(!forField.some((item) => item.id === fromFile.id));
    assert.equal(await HelpFaq.countDocuments({ key: (await HelpFaq.findById(fromFile.id)).key }), 1);
  });
});

describe("What's new", () => {
  it('starts from whats-new.md, shows a count of new notes, and clears it once seen', async () => {
    const notes = (await developer.api.get('/help/manage/whats-new').expect(200)).body.data.items;
    assert.ok(notes.some((note) => note.fromFile));

    // A note posted now is new for everyone it's for.
    await developer.api
      .post('/help/manage/whats-new', { title: 'Faster leads list', body: 'The Leads list opens faster.' })
      .expect(201);
    await developer.api
      .post('/help/manage/whats-new', {
        title: 'Beat plans for the week',
        body: 'Plan the week in Beat plans.',
        permissions: ['visit.field'],
      })
      .expect(201);
    let res = await exec.api.get('/help/whats-new').expect(200);
    assert.ok(res.body.data.items.some((note) => note.title === 'Faster leads list' && note.isNew));
    assert.ok(!res.body.data.items.some((note) => note.title === 'Beat plans for the week'));
    const unseen = res.body.data.unseen;
    assert.ok(unseen >= 1);
    res = await fieldExec.api.get('/help/whats-new').expect(200);
    assert.ok(res.body.data.items.some((note) => note.title === 'Beat plans for the week'));

    await exec.api.post('/help/whats-new/seen').expect(200);
    res = await exec.api.get('/help/whats-new').expect(200);
    assert.equal(res.body.data.unseen, 0);
    assert.ok(res.body.data.items.every((note) => !note.isNew));

    // Hidden notes disappear; only the Developer can post.
    const note = await WhatsNew.findOne({ title: 'Faster leads list' }).lean();
    await developer.api.patch(`/help/manage/whats-new/${note._id}`, { hidden: true }).expect(200);
    res = await exec.api.get('/help/whats-new').expect(200);
    assert.ok(!res.body.data.items.some((item) => item.title === 'Faster leads list'));
    await exec.api.post('/help/manage/whats-new', { title: 'Nope nope', body: 'Not allowed.' }).expect(403);
  });
});

describe('First-login tour', () => {
  it('is marked done for that person only', async () => {
    await exec.api.post('/help/tour/done').expect(200);
    const users = await server.models.User.find({ _id: { $in: [exec.user._id, fieldExec.user._id] } })
      .select('tourDoneAt')
      .lean();
    const done = Object.fromEntries(users.map((user) => [String(user._id), user.tourDoneAt]));
    assert.ok(done[String(exec.user._id)]);
    assert.equal(done[String(fieldExec.user._id)], null);
  });
});

describe('Help bot numbers', () => {
  const ask = (person, text) =>
    person.api.post('/orbi/ask', { mode: 'help', messages: [{ role: 'user', text }] }).expect(200);

  it('counts questions, 👍 / 👎 and "couldn\'t help", and keeps text only when sent on purpose', async () => {
    const good = (await ask(exec, 'how do I transfer a lead')).body.data;
    assert.ok(good.runId);
    answer = "I can't help with that one. [[NEED_PERSON]]";
    const bad = (await ask(exec, 'my screen is broken')).body.data;
    assert.equal(bad.needPerson, true);

    // No question text is kept on the runs.
    const runs = await WhatsAppAiRun.find({ kind: 'orbi', helpBot: { $exists: true } }).lean();
    assert.ok(!JSON.stringify(runs).includes('transfer a lead'));

    await exec.api.post('/help/bot/rating', { runId: good.runId, value: 'up' }).expect(200);
    // Nobody can rate someone else's answer.
    await fieldExec.api.post('/help/bot/rating', { runId: good.runId, value: 'down' }).expect(404);

    // The person sends the question they couldn't get answered.
    await exec.api
      .post('/help/bot/questions', { runId: bad.runId, question: 'my screen is broken', answer: bad.text })
      .expect(201);
    const shared = await HelpQuestion.findOne().lean();
    assert.equal(shared.reason, 'cant_help');

    const stats = (await developer.api.get('/help/manage/bot?days=30').expect(200)).body.data;
    assert.equal(stats.asked, 2);
    assert.equal(stats.couldntHelp, 1);
    assert.equal(stats.up, 1);
    assert.equal(stats.down, 0);
    assert.equal(stats.waiting, 1);
    await exec.api.get('/help/manage/bot').expect(403);

    // The Developer sees it with who asked, and marks it added to the FAQ.
    let list = (await developer.api.get('/help/manage/questions').expect(200)).body.data;
    assert.equal(list.items[0].question, 'my screen is broken');
    assert.equal(list.items[0].user.name, 'Ravi Content');
    assert.equal((await developer.api.get('/help/manage/questions/count').expect(200)).body.data.new, 1);
    await developer.api.patch(`/help/manage/questions/${list.items[0].id}`, { status: 'added' }).expect(200);
    list = (await developer.api.get('/help/manage/questions?status=new').expect(200)).body.data;
    assert.equal(list.total, 0);
    assert.equal(list.counts.added, 1);
  });
});
