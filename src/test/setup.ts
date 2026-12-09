import '@testing-library/jest-dom';

if (typeof Animation !== 'undefined') {
  const cancelAnimation = Animation.prototype.cancel;

  Animation.prototype.cancel = function (this: Animation) {
    cancelAnimation.call(this);
    this.finished.catch((error) => {
      if (!(error instanceof Error) || error.name !== 'AbortError') {
        throw error;
      }
    });
  };
}
