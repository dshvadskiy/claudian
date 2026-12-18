import { parseACPCLIArgs } from '@/providers/acp-cli/runtime/acpCLIArgs';

describe('parseACPCLIArgs', () => {
  it('parses standard, quoted, escaped, and empty CLI argument strings', () => {
    expect(parseACPCLIArgs('')).toEqual([]);
    expect(parseACPCLIArgs('   \t\n  ')).toEqual([]);
    expect(parseACPCLIArgs('acp')).toEqual(['acp']);
    expect(parseACPCLIArgs('acp --agent "my agent" --model \'kiro/auto\'')).toEqual([
      'acp',
      '--agent',
      'my agent',
      '--model',
      'kiro/auto',
    ]);
    expect(parseACPCLIArgs('--flag=a\\ b "escaped \\"quote\\""')).toEqual([
      '--flag=a b',
      'escaped "quote"',
    ]);
  });
});
