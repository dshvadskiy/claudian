import { RuntimeCommandCatalog } from '@/core/providers/commands/RuntimeCommandCatalog';

export class ACPCommandCatalog extends RuntimeCommandCatalog {
  constructor() {
    super({
      dropdownConfig: {
        providerId: 'acp',
        triggerChars: ['/'],
      },
    });
  }
}
