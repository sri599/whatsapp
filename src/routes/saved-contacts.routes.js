const express = require("express");
const {
  createSavedContact,
  deleteSavedContact,
  listSavedContacts,
  updateSavedContact
} = require("../controllers/saved-contacts.controller");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

router.get("/api/saved-contacts", requireAuth, listSavedContacts);
router.post("/api/saved-contacts", requireAuth, createSavedContact);
router.patch("/api/saved-contacts/:contactId", requireAuth, updateSavedContact);
router.delete("/api/saved-contacts/:contactId", requireAuth, deleteSavedContact);

module.exports = router;
