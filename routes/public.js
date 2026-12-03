// Use the same public router for the combined deployment and donor preview.
let donorRouter;

module.exports = (req, res, next) => {
  donorRouter ??= import('../donor-site/app.js').then(({ router }) => router);
  donorRouter.then(router => router(req, res, next)).catch(next);
};
