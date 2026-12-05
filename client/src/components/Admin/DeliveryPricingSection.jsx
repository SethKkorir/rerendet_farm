import React, { useState, useEffect, useMemo } from 'react';
import {
  KENYA_LOCATIONS,
  fetchKenyaLocations,
  getSubCountiesForCounty,
  getTownsForSubCounty,
  normalizeCountyKey
} from '../../utils/kenyaLocations';
import './DeliveryPricingSection.css';

const DeliveryPricingSection = ({ countyShipping = [], onChange }) => {
  const [kenyaData, setKenyaData] = useState({
    counties: Object.keys(KENYA_LOCATIONS).sort(),
    locations: KENYA_LOCATIONS,
    hierarchy: {}
  });
  const [search, setSearch] = useState('');
  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'custom' | 'free'
  const [bulkPrice, setBulkPrice] = useState('');
  const [expandedCounty, setExpandedCounty] = useState(null);
  const [draftOverrides, setDraftOverrides] = useState({});

  useEffect(() => {
    let mounted = true;
    fetchKenyaLocations().then((payload) => {
      if (mounted && payload?.counties?.length > 0) {
        setKenyaData(payload);
      }
    });
    return () => { mounted = false; };
  }, []);

  // Merge existing saved rates onto all 47 official counties (preserving legacy spellings)
  const mergedList = useMemo(() => {
    const savedByKey = new Map();
    for (const entry of Array.isArray(countyShipping) ? countyShipping : []) {
      if (!entry?.county) continue;
      const key = normalizeCountyKey(entry.county);
      savedByKey.set(key, {
        price: typeof entry.price === 'number' && !Number.isNaN(entry.price) ? entry.price : 500,
        overrides: Array.isArray(entry.overrides) ? entry.overrides : []
      });
    }

    return kenyaData.counties.map((countyName) => {
      const match = savedByKey.get(normalizeCountyKey(countyName));
      return {
        county: countyName,
        price: match ? match.price : 500,
        overrides: match ? match.overrides : []
      };
    });
  }, [countyShipping, kenyaData.counties]);

  const counts = useMemo(() => {
    let custom = 0;
    let free = 0;
    for (const item of mergedList) {
      if ((item.overrides || []).length > 0) custom++;
      if (Number(item.price) === 0) free++;
    }
    return { all: mergedList.length, custom, free };
  }, [mergedList]);

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedList.filter((item) => {
      if (filterTab === 'custom' && (item.overrides || []).length === 0) return false;
      if (filterTab === 'free' && Number(item.price) !== 0) return false;
      if (!q) return true;

      if (item.county.toLowerCase().includes(q)) return true;
      const inOverrides = (item.overrides || []).some(
        (ov) =>
          String(ov.subCounty || '').toLowerCase().includes(q) ||
          String(ov.town || '').toLowerCase().includes(q)
      );
      if (inOverrides) return true;

      const subs = getSubCountiesForCounty(kenyaData.hierarchy, item.county);
      if (subs.some((sc) => sc.toLowerCase().includes(q))) return true;

      const countyLocs = kenyaData.locations[item.county] || [];
      return countyLocs.some((t) => String(t).toLowerCase().includes(q));
    });
  }, [mergedList, filterTab, search, kenyaData.hierarchy, kenyaData.locations]);

  const commitList = (updater) => {
    const next = typeof updater === 'function' ? updater(mergedList) : updater;
    onChange?.(next);
  };

  const handleCountyPriceChange = (countyName, rawVal) => {
    const parsed = rawVal === '' ? 0 : Math.max(0, parseInt(rawVal, 10) || 0);
    commitList((list) =>
      list.map((item) => (item.county === countyName ? { ...item, price: parsed } : item))
    );
  };

  const handleApplyBulk = () => {
    if (bulkPrice === '') return;
    const parsed = Math.max(0, parseInt(bulkPrice, 10) || 0);
    const targetNames = new Set(filteredList.map((i) => i.county));
    commitList((list) =>
      list.map((item) => (targetNames.has(item.county) ? { ...item, price: parsed } : item))
    );
    setBulkPrice('');
  };

  const getDraft = (countyName) => (
    draftOverrides[countyName] || { subCounty: '', town: '', price: '' }
  );

  const updateDraft = (countyName, patch) => {
    setDraftOverrides((prev) => ({
      ...prev,
      [countyName]: { ...getDraft(countyName), ...patch }
    }));
  };

  const handleAddOverride = (countyName) => {
    const draft = getDraft(countyName);
    const subCounty = String(draft.subCounty || '').trim();
    const town = String(draft.town || '').trim();
    if (!subCounty && !town) return;
    if (draft.price === '') return;
    const price = Math.max(0, parseInt(draft.price, 10) || 0);

    commitList((list) =>
      list.map((item) => {
        if (item.county !== countyName) return item;
        const existing = Array.isArray(item.overrides) ? [...item.overrides] : [];
        const matchIdx = existing.findIndex(
          (ov) =>
            normalizeCountyKey(ov.subCounty) === normalizeCountyKey(subCounty) &&
            normalizeCountyKey(ov.town) === normalizeCountyKey(town)
        );
        if (matchIdx >= 0) {
          existing[matchIdx] = { subCounty, town, price };
        } else {
          existing.push({ subCounty, town, price });
        }
        return { ...item, overrides: existing };
      })
    );

    updateDraft(countyName, { town: '', price: '' });
  };

  const handleOverridePriceChange = (countyName, index, rawVal) => {
    const parsed = rawVal === '' ? 0 : Math.max(0, parseInt(rawVal, 10) || 0);
    commitList((list) =>
      list.map((item) => {
        if (item.county !== countyName) return item;
        const nextOverrides = (item.overrides || []).map((ov, idx) =>
          idx === index ? { ...ov, price: parsed } : ov
        );
        return { ...item, overrides: nextOverrides };
      })
    );
  };

  const handleRemoveOverride = (countyName, index) => {
    commitList((list) =>
      list.map((item) => {
        if (item.county !== countyName) return item;
        const nextOverrides = (item.overrides || []).filter((_, idx) => idx !== index);
        return { ...item, overrides: nextOverrides };
      })
    );
  };

  return (
    <div className="dp-root">
      {/* Toolbar */}
      <div className="dp-toolbar">
        <div className="dp-toolbar-top">
          <input
            type="text"
            className="dp-input dp-search"
            placeholder="Search county, sub-county, or town…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search counties, sub-counties, or towns"
          />

          <div className="dp-bulk-wrap">
            <span className="dp-bulk-label">Set visible to</span>
            <div className="dp-kes-field">
              <input
                type="number"
                min="0"
                className="dp-input dp-num dp-bulk-input"
                placeholder="KES"
                value={bulkPrice}
                onChange={(e) => setBulkPrice(e.target.value)}
                aria-label="Bulk shipping fee in KES"
              />
              <span className="dp-kes-unit">KES</span>
            </div>
            <button
              type="button"
              className="dp-btn dp-btn-secondary"
              disabled={bulkPrice === '' || filteredList.length === 0}
              onClick={handleApplyBulk}
            >
              Apply ({filteredList.length})
            </button>
          </div>
        </div>

        <div className="dp-tabs" role="tablist" aria-label="Filter delivery pricing">
          {[
            { id: 'all', label: `All (${counts.all})` },
            { id: 'custom', label: `Custom Rates (${counts.custom})` },
            { id: 'free', label: `Free (${counts.free})` }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filterTab === tab.id}
              className={`dp-tab ${filterTab === tab.id ? 'active' : ''}`}
              onClick={() => setFilterTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* County List */}
      <div className="dp-list">
        {filteredList.length === 0 ? (
          <div className="dp-empty">No matching counties found.</div>
        ) : (
          filteredList.map((item) => {
            const isExpanded = expandedCounty === item.county;
            const overrides = item.overrides || [];
            const subCounties = getSubCountiesForCounty(kenyaData.hierarchy, item.county);
            const draft = getDraft(item.county);
            const draftTowns = draft.subCounty
              ? getTownsForSubCounty(kenyaData.hierarchy, kenyaData.locations, item.county, draft.subCounty)
              : (kenyaData.locations[item.county] || []);

            return (
              <div key={item.county} className={`dp-county-block ${isExpanded ? 'expanded' : ''}`}>
                <div className="dp-county-row">
                  <div className="dp-county-meta">
                    <span className="dp-county-name">{item.county}</span>
                    {overrides.length > 0 && (
                      <span className="dp-override-count dp-num">
                        {overrides.length} {overrides.length === 1 ? 'custom rate' : 'custom rates'}
                      </span>
                    )}
                  </div>

                  <div className="dp-county-controls">
                    <div className="dp-kes-field">
                      <input
                        type="number"
                        min="0"
                        className="dp-input dp-num dp-price-input"
                        value={item.price}
                        onChange={(e) => handleCountyPriceChange(item.county, e.target.value)}
                        aria-label={`${item.county} default delivery fee in KES`}
                      />
                      <span className="dp-kes-unit">KES</span>
                    </div>

                    <button
                      type="button"
                      className="dp-toggle-btn"
                      onClick={() => setExpandedCounty(isExpanded ? null : item.county)}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? 'Hide' : 'Area rates'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="dp-overrides-panel">
                    {overrides.length > 0 && (
                      <div className="dp-override-list">
                        {overrides.map((ov, idx) => {
                          const label = ov.town
                            ? (ov.subCounty ? `${ov.subCounty} · ${ov.town}` : ov.town)
                            : `${ov.subCounty} (all towns)`;
                          return (
                            <div key={`${label}-${idx}`} className="dp-override-item">
                              <span className="dp-override-label">{label}</span>
                              <div className="dp-override-actions">
                                <div className="dp-kes-field">
                                  <input
                                    type="number"
                                    min="0"
                                    className="dp-input dp-num dp-price-input-sm"
                                    value={ov.price}
                                    onChange={(e) => handleOverridePriceChange(item.county, idx, e.target.value)}
                                    aria-label={`Price for ${label}`}
                                  />
                                  <span className="dp-kes-unit">KES</span>
                                </div>
                                <button
                                  type="button"
                                  className="dp-remove-btn"
                                  onClick={() => handleRemoveOverride(item.county, idx)}
                                >
                                  Remove
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Add Sub-County / Town Override */}
                    <div className="dp-add-row">
                      <select
                        className="dp-input dp-select"
                        value={draft.subCounty}
                        onChange={(e) => updateDraft(item.county, { subCounty: e.target.value, town: '' })}
                        aria-label={`Sub-county in ${item.county}`}
                      >
                        <option value="">All sub-counties</option>
                        {subCounties.map((sc) => (
                          <option key={sc} value={sc}>{sc}</option>
                        ))}
                      </select>

                      <select
                        className="dp-input dp-select"
                        value={draft.town}
                        onChange={(e) => updateDraft(item.county, { town: e.target.value })}
                        aria-label={`Town in ${item.county}`}
                      >
                        <option value="">
                          {draft.subCounty ? `All towns in ${draft.subCounty}` : 'Select specific town'}
                        </option>
                        {draftTowns.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>

                      <div className="dp-kes-field dp-add-price">
                        <input
                          type="number"
                          min="0"
                          className="dp-input dp-num"
                          placeholder={String(item.price)}
                          value={draft.price}
                          onChange={(e) => updateDraft(item.county, { price: e.target.value })}
                          aria-label={`Override price in KES for ${item.county}`}
                        />
                        <span className="dp-kes-unit">KES</span>
                      </div>

                      <button
                        type="button"
                        className="dp-btn dp-btn-primary"
                        disabled={(!draft.subCounty && !draft.town) || draft.price === ''}
                        onClick={() => handleAddOverride(item.county)}
                      >
                        Add
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default DeliveryPricingSection;
