import { computeSafeStreamDelta } from './stream-delta';

describe('computeSafeStreamDelta', () => {
  it('emits full text on first chunk', () => {
    expect(computeSafeStreamDelta('', 'Hello')).toEqual({
      delta: 'Hello',
      emitted: 'Hello',
      prefixDiverged: false,
    });
  });

  it('emits suffix on monotonic append', () => {
    expect(computeSafeStreamDelta('Hello', 'Hello world')).toEqual({
      delta: ' world',
      emitted: 'Hello world',
      prefixDiverged: false,
    });
  });

  it('emits empty delta when snapshot is unchanged', () => {
    expect(computeSafeStreamDelta('Hello', 'Hello')).toEqual({
      delta: '',
      emitted: 'Hello',
      prefixDiverged: false,
    });
  });

  it('holds back delta when prefix diverges during streaming re-decode', () => {
    expect(computeSafeStreamDelta('Title', '## Title')).toEqual({
      delta: '',
      emitted: 'Title',
      prefixDiverged: true,
    });
  });

  it('ignores empty next snapshot', () => {
    expect(computeSafeStreamDelta('Hello', '')).toEqual({
      delta: '',
      emitted: 'Hello',
      prefixDiverged: false,
    });
  });
});
