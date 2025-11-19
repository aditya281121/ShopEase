const fs = require('fs');
const path = require('path');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);


const PDFDocument = require('pdfkit');

const Product = require('../models/product');
const Order = require('../models/order');

const { fetchAllProducts, forwardError } = require('../utils');

exports.getIndex = (req, res, next) => {
  fetchAllProducts('shop/index', 'Shop', '/', req, res, next);
};

exports.getProducts = (req, res, next) => {
  fetchAllProducts(
    'shop/product-list',
    'All Products',
    '/products',
    req,
    res,
    next
  );
};

exports.getProduct = (req, res, next) => {
  Product.findById(req.params.productId)
    .then((product) => {
      res.render('shop/product-detail', {
        title: product.title,
        path: '/products',
        product
      });
    }).catch(err => forwardError(err, next));
};

exports.getCart = (req, res, next) => {
  req.user
    .populate('cart.products.productId')
    .execPopulate()
    .then((user) => {
      const products = user.cart.products;
      res.render('shop/cart', {
        title: 'Your Cart',
        path: '/cart',
        products
      });
    }).catch(err => forwardError(err, next));
};

exports.postCart = (req, res, next) => {
  Product.findById(req.body.productId)
    .then((product) => req.user.addToCart(product))
    .then(() => res.redirect('/cart'))
    .catch(err => forwardError(err, next));
};

exports.postCartDeleteProduct = (req, res, next) => {
  req.user
    .deleteProductFromCart(req.body.productId)
    .then(() => res.redirect('/cart'))
    .catch(err => forwardError(err, next));
};



exports.getCheckout = async (req, res, next) => {
  try {
    const user = await req.user.populate('cart.products.productId').execPopulate();
    const products = user.cart.products;

    // Modern Stripe Checkout (2025)
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],

      line_items: products.map(item => ({
        price_data: {
          currency: "usd",
          product_data: {
            name: item.productId.title,
            description: item.productId.description,
          },
          unit_amount: Math.round(item.productId.price * 100),   // Price in cents
        },
        quantity: item.quantity,
      })),

      success_url: `${req.protocol}://${req.get('host')}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${req.protocol}://${req.get('host')}/checkout/cancel`,
    });

    const total = products.reduce((sum, item) => {
      return sum + item.quantity * item.productId.price;
    }, 0);

    res.render("shop/checkout", {
      title: "Checkout",
      path: "/checkout",
      products,
      totalPrice: total,
      sessionId: session.id,
      publicKey: process.env.STRIPE_PUBLIC_KEY
    });

  } catch (err) {
    forwardError(err, next);
  }
};

exports.getOrders = (req, res, next) => {
  Order.find({ 'user.userId': req.user._id })
    .then((orders) => {
      res.render('shop/orders', {
        title: 'Your Orders',
        path: '/orders',
        orders
      });
    })
    .catch(err => forwardError(err, next));
};

exports.getCheckoutSuccess = async (req, res, next) => {
  try {
    const sessionId = req.query.session_id;

    // Verify payment status
    const session = await stripe.checkout.sessions.retrieve(sessionId);

    if (session.payment_status !== "paid") {
      return res.redirect("/checkout/cancel");
    }

    const user = await req.user.populate("cart.products.productId").execPopulate();

    const products = user.cart.products.map(prod => ({
      product: { ...prod.productId._doc },
      quantity: prod.quantity
    }));

    const order = new Order({
      user: {
        email: req.user.email,
        userId: req.user
      },
      products,
      stripeSessionId: sessionId
    });

    await order.save();
    await req.user.clearCart();

    res.redirect("/orders");

  } catch (err) {
    forwardError(err, next);
  }
};


exports.getInvoice = (req, res, next) => {
  const orderId = req.params.orderId;
  Order.findById(orderId)
    .then(order => {
      if (!order) {
        return forwardError('No order found for id = ' + orderId, next);
      }
      if (order.user.userId.toString() !== req.user._id.toString()) {
        return forwardError('Unauthorized', next);
      }

      const invoiceName = 'invoice-' + orderId + '.pdf';
      const invoicePath = path.join('data', 'invoices', invoiceName);

      
      const pdfDoc = new PDFDocument();
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        'inline; filename="' + invoiceName + '"'
      );
      pdfDoc.pipe(fs.createWriteStream(invoicePath));
      pdfDoc.pipe(res);

      pdfDoc.fontSize(26).text('Invoice', {
        underline: true
      });
      pdfDoc.text(' ');
      pdfDoc.text('-----------------------------------------------');
      pdfDoc.text(' ');
      let totalPrice = 0;
      order.products.forEach(prod => {
        pdfDoc.fontSize(14).text(
          prod.product.title
          + ' - ' +
          prod.quantity +
          ' x $' +
          prod.product.price
        );
        totalPrice += prod.product.price * prod.quantity;
      });
      pdfDoc.text(' ');
      pdfDoc.fontSize(18).text('Total Price: $' + totalPrice);

      pdfDoc.end();
    })
    .catch(err => forwardError(err, next));
};
