const DEVICE = 'caotang-desktop-account.device';
const LABEL = /^[A-Za-z0-9_-]{8,64}$/;

export function installDevice(storage: Pick<Storage, 'getItem' | 'setItem'>, fresh: () => string = () => crypto.randomUUID()): string {
  const saved = storage.getItem(DEVICE);
  if (saved !== null && LABEL.test(saved)) return saved;
  const label = fresh();
  storage.setItem(DEVICE, label);
  return label;
}
