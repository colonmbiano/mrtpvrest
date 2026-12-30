const express  = require('express');
const { upload, uploadImage } = require('../services/cloudinary.service');
const { authenticate, requireAdmin, requireTenantAccess } = require('../middleware/auth.middleware');
const router = express.Router();

// Roles que administran catálogo. OWNER y MANAGER también: en MRTPV Retail el
// encargado da de alta productos con foto desde la caja.
const UPLOAD_ROLES = ['ADMIN', 'OWNER', 'MANAGER', 'SUPER_ADMIN'];
const requireStaffOrSuper = (req, res, next) => {
  if (req.user && UPLOAD_ROLES.includes(req.user.role)) {
    next();
  } else {
    res.status(403).json({ error: 'Acceso denegado' });
  }
};

router.post('/image', authenticate, requireTenantAccess, requireStaffOrSuper, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se recibio imagen' });

    // Si viene de un restaurante, lo ponemos en su carpeta, si no, en 'global'
    const folder = req.restaurantSlug || 'global';
    // ?mode=banner sube en 16:9 (banners); ?mode=hero conserva la proporción
    // original sin recortar (portada panorámica); por defecto cuadrado.
    const mode = ['banner', 'hero'].includes(req.query.mode) ? req.query.mode : 'default';
    const url = await uploadImage(req.file.buffer, folder, mode);

    res.json({ url });
  } catch (error) {
    console.error('Error al subir imagen:', error);
    res.status(500).json({ error: 'Error al subir imagen a la nube' });
  }
});

module.exports = router;
