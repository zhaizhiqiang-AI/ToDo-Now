// 只接收用户选中的本地 File，逐首解码，不生成 URL、路径或持久记录。
export class LocalPlayer {
  constructor(createContext, onChange) {
    this.createContext = createContext;
    this.onChange = onChange;
    this.context = null;
    this.files = [];
    this.index = 0;
    this.generation = 0;
    this.state = 'empty';
    this.buffer = null;
    this.node = null;
    this.offset = 0;
  }

  get file() { return this.files[this.index]; }
  get duration() { return this.buffer?.duration ?? 0; }
  get position() {
    const passed = this.node ? this.context.currentTime - this.started : 0;
    return Math.min(this.duration, this.offset + Math.max(0, passed));
  }
  setState(state) {
    this.state = state;
    this.onChange();
  }
  stopNode() {
    if (!this.node) return;
    this.node.onended = null;
    this.node.stop();
    this.node.disconnect();
    this.node = null;
  }
  clear() {
    this.generation++;
    this.stopNode();
    this.buffer = null;
    this.files = [];
    this.offset = this.index = 0;
    this.setState('empty');
  }
  select(files) {
    if (!files.length || files.length > 32 || files.some(file => file.size <= 0 || file.size > 32 * 1024 * 1024)) {
      return false;
    }
    this.clear();
    this.files = files.slice();
    this.setState('ready');
    return true;
  }
  async play() {
    if (!this.file || this.node || this.state === 'loading') return;
    const generation = ++this.generation;
    this.setState('loading');
    try {
      this.context ??= this.createContext();
      await this.context.resume();
      if (generation !== this.generation) return;
      if (!this.buffer) {
        const bytes = await this.file.arrayBuffer();
        if (generation !== this.generation) return;
        const decoded = await this.context.decodeAudioData(bytes);
        if (generation !== this.generation) return;
        this.buffer = decoded;
      }
      const node = this.context.createBufferSource();
      node.buffer = this.buffer;
      node.connect(this.context.destination);
      node.onended = () => {
        if (node !== this.node) return;
        node.disconnect();
        this.node = null;
        this.offset = 0;
        if (this.index + 1 < this.files.length) this.move(1, true);
        else this.setState('ended');
      };
      this.started = this.context.currentTime;
      node.start(0, this.offset);
      this.node = node;
      this.setState('playing');
    } catch {
      if (generation !== this.generation) return;
      this.stopNode();
      this.buffer = null;
      this.offset = 0;
      this.setState('error');
    }
  }
  pause() {
    if (!this.node && this.state !== 'loading') return;
    this.generation++;
    this.offset = this.position;
    this.stopNode();
    this.setState('paused');
  }
  move(delta, play = this.state === 'playing' || this.state === 'loading') {
    if (!this.files.length) return;
    this.generation++;
    this.stopNode();
    this.index = (this.index + delta + this.files.length) % this.files.length;
    this.offset = 0;
    this.buffer = null;
    this.setState('ready');
    if (play) return this.play();
  }
  seek(fraction) {
    if (!this.duration || !Number.isFinite(fraction)) return;
    const playing = !!this.node;
    this.pause();
    this.offset = Math.max(0, Math.min(0.9999, fraction)) * this.duration;
    this.setState('paused');
    if (playing) return this.play();
  }
}
