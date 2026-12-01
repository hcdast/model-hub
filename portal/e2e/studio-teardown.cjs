module.exports = async () => {
  await fetch('http://127.0.0.1:7333/__isolated_test_shutdown', { method: 'POST' }).catch(() => {});
};
