import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { isRollbackBaseMemory } from './memoryRollback.js';

const source = readFileSync(new URL('./addlore.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const implementation = source.slice(source.indexOf('export async function addMemoryToLorebook('),
    source.indexOf('\n/**\n * Populates a lorebook entry', source.indexOf('export async function addMemoryToLorebook(')))
    .replace('export async function', 'async function');

function harness(enabled, entries = {}, { failSave = false, failPopulate = false } = {}) {
    const state = { data: { entries: structuredClone(entries) }, saves: [], nextUid: 100 };
    const context = vm.createContext({
        console: { error() {} }, Object, String, isRollbackBaseMemory,
        MODULE_NAME: 'STMemoryBooks-AddLore',
        extension_settings: { STMemoryBooks: { moduleSettings: {
            onlyLatestMemoryEnabled: enabled, refreshEditor: false, showNotifications: false,
        } } },
        i18n: (_key, fallback) => fallback,
        createWorldInfoEntry: (_name, data) => {
            const entry = { uid: state.nextUid++ };
            data.entries[entry.uid] = entry;
            return entry;
        },
        populateLorebookEntry: (entry, result, title, settings) => {
            if (failPopulate) throw new Error('Population failed');
            Object.assign(entry, { stmemorybooks: true, disable: false, content: result.content,
                comment: title, constant: settings.constVectMode === 'blue', vectorized: settings.constVectMode === 'link' });
        },
        sanitizeTitle: String,
        generateEntryTitle: () => 'New memory',
        isCharacterAwarenessDisabled: () => false,
        saveWorldInfo: async (name, data) => {
            if (failSave) throw new Error('Save failed');
            state.saves.push({ name, data: structuredClone(data) });
        },
        getAutoHideRanges: () => ({ mode: 'none' }),
    });
    vm.runInContext(`${implementation}\nglobalThis.add = addMemoryToLorebook;`, context);
    state.add = (mode = 'link', name = 'memories', content = 'New content') => context.add(
        { content, lorebookSettings: { constVectMode: mode } },
        { valid: true, name, data: state.data },
        { updateHighestMemoryProcessed: false },
    );
    return state;
}

test('new memory disables all older base memories across chats, retaining other fields and entry types', async () => {
    const entries = {
        1: { uid: 1, stmemorybooks: true, disable: false, STMB_chatId: 'a', content: 'First', vectorized: true },
        2: { uid: 2, stmemorybooks: true, STMB_chatId: 'b', content: 'Second', constant: true },
        3: { uid: 3, stmemorybooks: true, disable: true, content: 'Already disabled' },
        4: { uid: 4, disable: false, content: 'Unrelated lore' },
        5: { uid: 5, stmemorybooks: true, stmbSummary: true, stmbSummaryTier: 2, disable: false },
        6: { uid: 6, stmemorybooks: true, stmbArc: true, disable: false },
        7: { uid: 7, stmemorybooks: true, type: 'chapter', disable: false },
        8: { uid: 8, STMB_sidePromptHistory: { version: 1 }, disable: false },
        9: { uid: 9, stmemorybooks: true, STMB_sidePromptRegeneration: { version: 2 }, disable: false },
        10: { uid: 10, stmemorybooks: true, STMB_sidePromptHistory: { version: 1 }, disable: false },
    };
    const state = harness(true, entries);
    assert.equal((await state.add()).success, true);
    assert.equal(state.saves.length, 1);
    for (const id of [1, 2, 3]) assert.deepEqual(state.data.entries[id], { ...entries[id], disable: true });
    for (const id of [4, 5, 6, 7, 8, 9, 10]) assert.deepEqual(state.data.entries[id], entries[id]);
    assert.equal(state.saves[0].data.entries[100].disable, false);
    assert.equal(state.saves[0].data.entries[1].disable, true);
});

for (const enabled of [undefined, false]) {
    test(`option ${enabled} leaves previous enabled and disabled states unchanged`, async () => {
        const entries = { 1: { stmemorybooks: true, disable: false }, 2: { stmemorybooks: true, disable: true } };
        const state = harness(enabled, entries);
        assert.equal((await state.add()).success, true);
        assert.deepEqual(state.data.entries[1], entries[1]);
        assert.deepEqual(state.data.entries[2], entries[2]);
    });
}

for (const mode of ['link', 'blue', 'green']) {
    test(`successive ${mode} memories leave only the last save enabled without changing activation mode`, async () => {
        const state = harness(true);
        assert.equal((await state.add(mode)).success, true);
        assert.equal((await state.add(mode)).success, true);
        assert.equal(state.data.entries[100].disable, true);
        assert.equal(state.data.entries[101].disable, false);
        for (const entry of Object.values(state.data.entries)) {
            assert.equal(entry.constant, mode === 'blue');
            assert.equal(entry.vectorized, mode === 'link');
        }
    });
}

test('save rejection restores exact previous disable fields', async () => {
    const entries = { 1: { stmemorybooks: true }, 2: { stmemorybooks: true, disable: false },
        3: { stmemorybooks: true, disable: true } };
    const state = harness(true, entries, { failSave: true });
    assert.equal((await state.add()).success, false);
    for (const id of [1, 2, 3]) assert.deepEqual(state.data.entries[id], entries[id]);
    assert.equal(state.saves.length, 0);
});

test('invalid content and population errors do not disable older memories', async () => {
    const entries = { 1: { stmemorybooks: true, disable: false } };
    const state = harness(true, entries, { failPopulate: true });
    assert.equal((await state.add('link', 'memories', '')).success, false);
    assert.equal((await state.add()).success, false);
    assert.deepEqual(state.data.entries[1], entries[1]);
    assert.equal(state.saves.length, 0);
});

test('a different destination lorebook is not modified', async () => {
    const first = harness(true, { 1: { stmemorybooks: true, disable: false } });
    const second = harness(true, { 2: { stmemorybooks: true, disable: false } });
    await first.add('link', 'first');
    assert.equal(second.data.entries[2].disable, false);
    await second.add('link', 'second');
    assert.equal(first.data.entries[100].disable, false);
    assert.equal(second.data.entries[2].disable, true);
});