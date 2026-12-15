import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { canonicalMessages, classify, renderTranscript, toolResultPayload, withSystemPrompt } from '../transcript.js'

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] })
const textBlock = (text) => ({ type: 'text', text })

// DSH 0.3 `system/message` payloads keep notices and section text as separate
// content blocks attributed by `source.sections`. Admission trims each block
// but preserves meaningful whitespace inside it.
const initialSystem = {
  id: 'system-initial',
  role: 'system',
  content: [
    textBlock('Stable instructions.'),
    textBlock('Directory: /first'),
    textBlock('Third instructions.'),
  ],
  source: {
    kind: 'system-prompt',
    sections: [
      { name: 'stable', order: 1, state: 'active', contentIndex: 0 },
      { name: 'directory', order: 2, state: 'active', contentIndex: 1 },
      { name: 'third', order: 3, state: 'active', contentIndex: 2 },
    ],
  },
}

const sectionUpdate = {
  id: 'system-update-1',
  role: 'system',
  content: [
    textBlock('The following replaces the earlier instructions from stable.'),
    textBlock('Stable rule.\n  Keep indentation.\n\nAnd a blank line.'),
    textBlock('The earlier instructions from directory no longer apply.'),
    textBlock(''),
    textBlock('Third retired.'),
  ],
  source: {
    kind: 'system-prompt',
    sections: [
      { name: 'stable', order: 1, state: 'active', contentIndex: 1, noticeIndex: [0] },
      { name: 'directory', order: 2, state: 'active', contentIndex: 3, noticeIndex: [2] },
      { name: 'third', state: 'retired', noticeIndex: [4] },
    ],
  },
}

describe('transcript', () => {
  it('renders a system prompt and an image placeholder into one user message', () => {
    const image = { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png' } }
    const rendered = renderTranscript([
      { role: 'system', content: [{ type: 'text', text: 'Be brief.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Look' }, image] },
    ])
    assert.match(rendered.text, /System:\nBe brief\./)
    assert.match(rendered.text, /User:\nLook\n\[image 1\]/)
    assert.equal(rendered.images.length, 1)
  })

  it('renders every text block of a section-update system message in order', () => {
    const rendered = renderTranscript([
      initialSystem,
      user('first'),
      assistant('answer'),
      sectionUpdate,
      user('next'),
    ])
    assert.deepEqual(rendered.images, [])
    assert.equal(rendered.text, [
      'System:',
      'Stable instructions.',
      '',
      'Directory: /first',
      '',
      'Third instructions.',
      '',
      'User:',
      'first',
      '',
      'Assistant:',
      'answer',
      '',
      'System:',
      'The following replaces the earlier instructions from stable.',
      '',
      'Stable rule.',
      '  Keep indentation.',
      '',
      'And a blank line.',
      '',
      'The earlier instructions from directory no longer apply.',
      '',
      'Third retired.',
      '',
      'User:',
      'next',
    ].join('\n'))
  })

  it('renders an all-empty or whitespace-only system message as nothing', () => {
    const blankSystem = {
      id: 'system-blank',
      role: 'system',
      content: [textBlock(''), textBlock(' \n\t ')],
      source: {
        kind: 'system-prompt',
        sections: [{ name: 'blank', order: 1, state: 'active', contentIndex: 0 }],
      },
    }
    assert.deepEqual(renderTranscript([blankSystem]), { text: '', images: [] })
    assert.equal(renderTranscript([blankSystem, user('hi')]).text, 'User:\nhi')
    assert.equal(renderTranscript([{ role: 'system', content: ' \n\t ' }]).text, '')
  })

  it('ignores a malformed non-object message entry', () => {
    assert.deepEqual(renderTranscript([null, user('hi')]), { text: 'User:\nhi', images: [] })
  })

  it('trims system block edges while preserving interior whitespace and blank lines', () => {
    const paddedSystem = {
      id: 'system-padded',
      role: 'system',
      content: [
        textBlock('  \nFirst block with edge whitespace.\t\n'),
        textBlock('   '),
        textBlock('  Second block:\n    indented line\n\nblank line inside\t '),
        textBlock(''),
        textBlock('Third block.  '),
      ],
      source: {
        kind: 'system-prompt',
        sections: [
          { name: 'first', order: 1, state: 'active', contentIndex: 0 },
          { name: 'second', order: 2, state: 'active', contentIndex: 2 },
          { name: 'third', order: 3, state: 'active', contentIndex: 4 },
        ],
      },
    }
    assert.equal(renderTranscript([paddedSystem]).text, [
      'System:',
      'First block with edge whitespace.',
      '',
      'Second block:',
      '    indented line',
      '',
      'blank line inside',
      '',
      'Third block.',
    ].join('\n'))
  })

  it('continues a text turn with only the new user message', () => {
    const seen = canonicalMessages([user('hi'), assistant('hello')])
    const next = [user('hi'), assistant('hello'), user('again')]
    const plan = classify(seen, next, new Set())
    assert.equal(plan.kind, 'follow-up')
    assert.deepEqual(plan.messages, [user('again')])
  })

  it('classifies an appended section update as a follow-up', () => {
    const firstRequest = [initialSystem, user('first')]
    const seen = canonicalMessages([...firstRequest, assistant('answer')])
    const nextRequest = [...firstRequest, assistant('answer'), sectionUpdate, user('next')]
    const plan = classify(seen, nextRequest, new Set())
    assert.equal(plan.kind, 'follow-up')
    assert.deepEqual(plan.messages, [sectionUpdate, user('next')])
    assert.match(renderTranscript(plan.messages).text, /^System:\nThe following replaces the earlier instructions from stable\./)
  })

  it('classifies an appended reset or complete system message as a follow-up', () => {
    const firstRequest = [initialSystem, user('first')]
    const seen = canonicalMessages([...firstRequest, assistant('answer')])
    const cases = [
      {
        message: {
          id: 'system-reset-sections',
          role: 'system',
          content: [
            textBlock('From this point onward, the following system-prompt sections replace all earlier system-prompt sections.'),
            textBlock('Ordinary instructions.'),
          ],
          source: {
            kind: 'system-prompt',
            sections: [{ name: 'ordinary', order: 1, state: 'active', contentIndex: 1 }],
            reset: true,
          },
        },
        rendered: [
          'System:',
          'From this point onward, the following system-prompt sections replace all earlier system-prompt sections.',
          '',
          'Ordinary instructions.',
          '',
          'User:',
          'next',
        ].join('\n'),
      },
      {
        message: {
          id: 'system-complete-reset',
          role: 'system',
          content: [
            textBlock('From this point onward, the following complete system prompt replaces all earlier system-prompt sections.'),
            textBlock('Exclusive instructions.'),
          ],
          source: {
            kind: 'system-prompt',
            sections: [{ name: 'exclusive', order: 2, state: 'active', contentIndex: 1 }],
            reset: true,
            complete: true,
          },
        },
        rendered: [
          'System:',
          'From this point onward, the following complete system prompt replaces all earlier system-prompt sections.',
          '',
          'Exclusive instructions.',
          '',
          'User:',
          'next',
        ].join('\n'),
      },
    ]
    for (const { message, rendered } of cases) {
      const nextRequest = [...firstRequest, assistant('answer'), message, user('next')]
      const plan = classify(seen, nextRequest, new Set())
      assert.equal(plan.kind, 'follow-up')
      assert.deepEqual(plan.messages, [message, user('next')])
      assert.equal(renderTranscript(plan.messages).text, rendered)
    }
  })

  it('recognizes a held tool result and rejects a rewritten history', () => {
    const seen = canonicalMessages([user('hi')])
    const next = [
      user('hi'),
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: 'ok' }] },
    ]
    assert.equal(classify(seen, next, new Set(['call-1'])).kind, 'tools')
    assert.equal(classify(seen, [user('other')], new Set()).kind, 'fresh')
    assert.equal(classify(seen, next, new Set()).kind, 'fresh')
  })

  it('falls back to fresh when a tool-result continuation also carries a section update', () => {
    const firstRequest = [initialSystem, user('list')]
    const seen = canonicalMessages(firstRequest)
    const toolCall = { role: 'assistant', content: [{ type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' }] }
    const toolResult = { role: 'tool', toolCallId: 'call-1', content: [textBlock('file.txt')] }
    const continuation = [...firstRequest, toolCall, toolResult]
    const withUpdate = [...continuation, sectionUpdate]
    const pendingIds = new Set(['call-1'])

    assert.equal(classify(seen, continuation, pendingIds).kind, 'tools')
    assert.equal(classify(seen, withUpdate, pendingIds).kind, 'fresh')

    const rendered = renderTranscript(withUpdate)
    assert.match(rendered.text, /Tool result \(call-1\):\nfile\.txt/)
    assert.match(
      rendered.text,
      /System:\nThe following replaces the earlier instructions from stable\.\n\nStable rule\.\n {2}Keep indentation\.\n\nAnd a blank line\.\n\nThe earlier instructions from directory no longer apply\.\n\nThird retired\./,
    )
  })

  it('classifies a compaction reset that rewrites the history prefix as fresh', () => {
    const seen = canonicalMessages([initialSystem, user('first'), assistant('answer')])
    // Compaction rebuilds the head system node from the current sections and
    // summarizes the conversation that preceded the retry.
    const resetSystem = {
      id: 'system-reset',
      role: 'system',
      content: [textBlock('Compacted instructions.')],
      source: {
        kind: 'system-prompt',
        sections: [{ name: 'stable', order: 1, state: 'active', contentIndex: 0 }],
        reset: true,
      },
    }
    const nextRequest = [resetSystem, user('Summary of earlier turns.'), user('next')]
    assert.equal(classify(seen, nextRequest, new Set()).kind, 'fresh')
  })

  it('puts a one-shot system prompt ahead of the transcript', () => {
    assert.equal(withSystemPrompt(undefined, 'User:\nhi'), 'User:\nhi')
    assert.equal(withSystemPrompt('  ', 'User:\nhi'), 'User:\nhi')
    assert.equal(withSystemPrompt('Name it.', 'User:\nhi'), 'System:\nName it.\n\nUser:\nhi')
    assert.equal(withSystemPrompt('Name it.', ''), 'System:\nName it.')
  })

  it('keeps rendering a legacy whole-prompt system message and a one-shot prompt', () => {
    const legacy = {
      id: 'system-legacy',
      role: 'system',
      content: [textBlock('Legacy instructions.')],
      source: { kind: 'system-prompt' },
    }
    const rendered = renderTranscript([legacy, user('hi')])
    assert.equal(rendered.text, 'System:\nLegacy instructions.\n\nUser:\nhi')
    assert.equal(
      withSystemPrompt('Name it.', rendered.text),
      'System:\nName it.\n\nSystem:\nLegacy instructions.\n\nUser:\nhi',
    )
  })

  it('returns an error envelope for a failed tool result', async () => {
    const payload = await toolResultPayload({
      role: 'tool',
      toolCallId: 'call-1',
      isError: true,
      content: [{ type: 'text', text: 'nope' }],
    }, async () => {
      throw new Error('unused')
    })
    assert.deepEqual(payload, { content: [{ type: 'text', text: 'nope' }], isError: true })
  })
})
