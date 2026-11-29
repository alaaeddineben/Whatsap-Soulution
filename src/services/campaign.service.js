const CampaignModel = require('../db/models/campaign.model');
const MessageModel = require('../db/models/message.model');
const { getDb } = require('../db/database');
const config = require('../../config/config');

const CampaignService = {
  create(data) {
    return CampaignModel.create({
      name: data.name,
      type: data.type,
      status: 'draft',
      message_text: data.message_text,
      media_path: data.media_path || null,
      scheduled_at: data.scheduled_at || null,
      min_delay: data.min_delay || config.defaultMinDelay,
      max_delay: data.max_delay || config.defaultMaxDelay,
      daily_limit: data.daily_limit || config.defaultDailyLimit,
      group_id: data.group_id ? Number(data.group_id) : null,
      account_id: data.account_id ? Number(data.account_id) : 1,
    });
  },

  startBulk(campaignId, phones) {
    const campaign = CampaignModel.findById(campaignId);
    if (!campaign) throw new Error('Campagne introuvable');
    if (campaign.status === 'running') throw new Error('La campagne est déjà en cours');

    MessageModel.bulkInsert(campaignId, phones);
    CampaignModel.updateStatus(campaignId, 'running');
    return CampaignModel.findById(campaignId);
  },

  startBulkAllContacts(campaignId, groupId = null) {
    const campaign = CampaignModel.findById(campaignId);
    const gid = groupId !== null && groupId !== undefined && groupId !== '' ? Number(groupId) : (campaign?.group_id || null);
    const db = getDb();
    const phones = gid
      ? db.prepare('SELECT phone FROM contacts WHERE is_valid = 1 AND group_id = ?').all(gid).map((r) => r.phone)
      : db.prepare('SELECT phone FROM contacts WHERE is_valid = 1').all().map((r) => r.phone);
    if (!phones.length) throw new Error(gid ? 'Aucun contact dans ce groupe' : 'Aucun contact disponible');
    return this.startBulk(campaignId, phones);
  },

  pause(campaignId) {
    CampaignModel.updateStatus(campaignId, 'paused');
    return CampaignModel.findById(campaignId);
  },

  resume(campaignId) {
    CampaignModel.updateStatus(campaignId, 'running');
    return CampaignModel.findById(campaignId);
  },

  getAll(opts) { return CampaignModel.findAll(opts); },
  getById(id) {
    const campaign = CampaignModel.findById(id);
    if (!campaign) throw new Error('Campagne introuvable');
    return campaign;
  },
  getMessages(campaignId, opts) { return MessageModel.getByCampaign(campaignId, opts); },
  delete(campaignId) { CampaignModel.deleteById(campaignId); },
};

module.exports = CampaignService;
