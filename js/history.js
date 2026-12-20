// Простая история на снимках состояния. record() вызывается ПЕРЕД изменением.
// restore(снимок, текущий) получает и только что снятый текущий снимок: туда можно дописать то,
// что известно только при восстановлении (так история рельефа хранит заплатки, см. js/editor/world.js).
export class History {
  constructor(capture, restore, limit = 60) {
    this.capture = capture;
    this.restore = restore;
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }
  record() {
    this.undoStack.push(this.capture());
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }
  undo() {
    if (!this.undoStack.length) return false;
    const cur = this.capture();
    this.restore(this.undoStack.pop(), cur);
    this.redoStack.push(cur);
    return true;
  }
  redo() {
    if (!this.redoStack.length) return false;
    const cur = this.capture();
    this.restore(this.redoStack.pop(), cur);
    this.undoStack.push(cur);
    return true;
  }
  /** Забыть последнюю запись (действие ничего не изменило). */
  discard() { this.undoStack.pop(); }
  clear() { this.undoStack.length = 0; this.redoStack.length = 0; }
}
