import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

// Routes of the example applications' designed pages (#217); test runtime only (ADR 017).
const SupplierReviewsController = () =>
  import('#tests/fixtures/modules/suppliers/controllers/reviews_controller')

router
  .group(() => {
    router.get('/suppliers/reviews', [SupplierReviewsController, 'index'])
  })
  .use(middleware.auth())
