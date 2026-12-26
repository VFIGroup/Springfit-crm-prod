/**
 * Pure rules of WhatsApp templates (no database, no Meta): what the CRM can send, Meta's limits
 * for filled-in values, the Cloud API components and the preview. (Header file sniffing and cost
 * estimates need the server's settings: whatsapp-template-send.test.js.)
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyzeTemplate,
  buildComponents,
  checkValues,
  renderPreview,
} from '../src/modules/whatsapp/template-compat.js';

const template = (components, extra = {}) => ({
  components,
  category: 'UTILITY',
  status: 'APPROVED',
  ...extra,
});

describe('template compatibility', () => {
  it('finds every blank: text header, body, dynamic link and coupon code', () => {
    const analysis = analyzeTemplate(
      template([
        { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}', example: { header_text: ['#9'] } },
        { type: 'BODY', text: 'Hi {{1}}, {{2}} and {{1}} again', example: { body_text: [['Asha', 'x']] } },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Track',
              url: 'https://t.example.com/{{1}}',
              example: ['https://t.example.com/a'],
            },
            { type: 'COPY_CODE', example: 'SAVE5' },
            { type: 'QUICK_REPLY', text: 'Stop' },
            { type: 'URL', text: 'Site', url: 'https://example.com' },
          ],
        },
      ]),
    );
    assert.equal(analysis.sendable, true);
    assert.deepEqual(
      analysis.slots.map((slot) => [slot.slot, slot.kind, slot.example]),
      [
        ['header:1', 'text', '#9'],
        ['body:1', 'text', 'Asha'],
        ['body:2', 'text', 'x'],
        ['button:0', 'url', 'https://t.example.com/a'],
        ['button:1:coupon', 'coupon', 'SAVE5'],
      ],
    );
  });

  it('says why a template can’t be sent', () => {
    const reasons = (components, extra) =>
      analyzeTemplate(template(components, extra)).problems.map((p) => p.code);
    assert.deepEqual(
      reasons([
        { type: 'HEADER', format: 'LOCATION' },
        { type: 'BODY', text: 'x' },
      ]),
      ['header'],
    );
    assert.deepEqual(
      reasons([
        { type: 'BODY', text: 'x' },
        { type: 'CAROUSEL', cards: [] },
      ]),
      ['component'],
    );
    assert.deepEqual(
      reasons([
        { type: 'BODY', text: 'x' },
        { type: 'BUTTONS', buttons: [{ type: 'FLOW', text: 'Go' }] },
      ]),
      ['button'],
    );
    assert.deepEqual(reasons([{ type: 'BODY', text: 'x' }], { category: 'AUTHENTICATION' }), [
      'authentication',
    ]);
    assert.deepEqual(reasons([{ type: 'FOOTER', text: 'x' }]), ['no_body']);
  });

  it('applies Meta’s limits to the filled-in message', () => {
    const analysis = analyzeTemplate(
      template([
        { type: 'HEADER', format: 'TEXT', text: 'Hello {{1}}' },
        { type: 'BODY', text: 'Body {{1}}' },
        { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Go', url: 'https://e.example.com/{{1}}' }] },
      ]),
    );
    const codes = (values) => checkValues(analysis, values).map((p) => `${p.slot}:${p.code}`);
    assert.deepEqual(codes({ 'header:1': 'A', 'body:1': 'B', 'button:0': 'c' }), []);
    assert.deepEqual(codes({ 'header:1': 'x'.repeat(60), 'body:1': 'B', 'button:0': 'c' }), [
      'header:length',
    ]);
    assert.deepEqual(codes({ 'header:1': 'A', 'body:1': 'y'.repeat(1020), 'button:0': 'c' }), [
      'body:length',
    ]);
    assert.deepEqual(codes({ 'header:1': 'A', 'body:1': 'tab\there', 'button:0': 'has space' }), [
      'body:1:format',
      'button:0:format',
    ]);
    assert.deepEqual(codes({}), ['header:1:missing', 'body:1:missing', 'button:0:missing']);
  });

  it('checks the header file against what the header takes', () => {
    const analysis = analyzeTemplate(
      template([
        { type: 'HEADER', format: 'VIDEO' },
        { type: 'BODY', text: 'x' },
      ]),
    );
    assert.equal(checkValues(analysis, {}, null)[0].code, 'missing');
    assert.equal(checkValues(analysis, {}, { mimeType: 'image/jpeg', size: 10 })[0].code, 'type');
    assert.equal(
      checkValues(analysis, {}, { mimeType: 'video/mp4', size: 17 * 1024 * 1024 })[0].code,
      'size',
    );
    assert.deepEqual(checkValues(analysis, {}, { mimeType: 'video/mp4', size: 1024 }), []);
  });

  it('builds the Cloud API components and the preview, with named blanks', () => {
    const analysis = analyzeTemplate(
      template(
        [
          { type: 'HEADER', format: 'TEXT', text: 'For {{first_name}}' },
          { type: 'BODY', text: 'Hi {{first_name}}, from {{brand}}' },
          { type: 'FOOTER', text: 'Reply STOP to opt out' },
          {
            type: 'BUTTONS',
            buttons: [{ type: 'PHONE_NUMBER', text: 'Call', phone_number: '+910000000000' }],
          },
        ],
        { parameterFormat: 'NAMED' },
      ),
    );
    const values = { 'header:first_name': 'Asha', 'body:first_name': 'Asha', 'body:brand': 'Durfi' };
    assert.deepEqual(buildComponents(analysis, values), [
      { type: 'header', parameters: [{ type: 'text', text: 'Asha', parameter_name: 'first_name' }] },
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Asha', parameter_name: 'first_name' },
          { type: 'text', text: 'Durfi', parameter_name: 'brand' },
        ],
      },
    ]);
    const preview = renderPreview(analysis, { 'body:first_name': 'Asha' });
    assert.deepEqual(preview.header, { format: 'TEXT', text: 'For {{first_name}}' });
    assert.equal(preview.body, 'Hi Asha, from {{brand}}');
    assert.equal(preview.footer, 'Reply STOP to opt out');
    assert.equal(preview.buttons[0].phone, '+910000000000');
  });
});
