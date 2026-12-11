// Простая история на снимках состояния. record() вызывается ПЕРЕД изменением.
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
    this.redoStack.push(this.capture());
    this.restore(this.undoStack.pop());
    return true;
  }
  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this.capture());
    this.restore(this.redoStack.pop());
    return true;
  }
  /** Забыть последнюю запись (действие ничего не изменило). */
  discard() { this.undoStack.pop(); }
  clear() { this.undoStack.length = 0; this.redoStack.length = 0; }
}
