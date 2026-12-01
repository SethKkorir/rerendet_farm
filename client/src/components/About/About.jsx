import React, { useState, useContext } from 'react';
import { motion } from 'framer-motion';
import {
  FaArrowRight,
  FaMugHot
} from 'react-icons/fa';
import { AppContext } from '../../context/AppContext';
import BrewGuideModal from '../BrewGuide/BrewGuideModal';
import './About.css';

const About = () => {
  const { publicSettings, showNotification } = useContext(AppContext);
  const [isBrewGuideOpen, setIsBrewGuideOpen] = useState(false);

  const aboutData = publicSettings?.about || {};
  const story =
    aboutData.story ||
    'Founded in Bomet County, Kenya, Rerendet Farm has been cultivating exceptional single-origin coffee for generations.';
  const subStory =
    aboutData.subStory ||
    'Our name comes from the local Kalenjin word for the evergreen tree that provides shade for our coffee plants. Cultivated on our family farm in Bomet County, Kenya, our beans develop slowly in fertile highland soil, allowing balanced flavors to mature naturally before harvest. Each batch is hand-picked, carefully processed, and freshly roasted to order.';
  const image =
    aboutData.imageUrl ||
    '/images/coffee/Rerendet_CoffeeFarm.png';

  return (
    <>
      <section id="about" className="about-scand-section">
        <div className="about-scand-container">
          <div className="about-scand-grid">

            {/* ── Left Column: Clean Architectural Showcase ── */}
            <motion.div
              className="about-scand-visual"
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-50px' }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            >
              <div className="about-main-image-wrap">
                <img
                  src={image}
                  alt="Rerendet Coffee Farm"
                  className="about-main-image"
                  loading="lazy"
                  onError={(e) => {
                    e.target.src = '/images/coffee/Rerendet_CoffeeFarm.png';
                  }}
                />
              </div>
            </motion.div>

            {/* ── Right Column: Story & Heritage Content ── */}
            <motion.div
              className="about-scand-content"
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-50px' }}
              transition={{ duration: 0.8, delay: 0.15, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* Bold Editorial Title */}
              <h2 className="about-scand-title">
                The Soul of <span className="about-title-gold">Rerendet</span>
              </h2>

              {/* Narrative Story */}
              <div className="about-narrative">
                <p className="about-story-lead">{story}</p>
                <p className="about-story-sub">{subStory}</p>
              </div>

              {/* Actions Row */}
              <div className="about-actions-row">
                <button
                  type="button"
                  className="about-cta-btn about-cta-btn--coming-soon"
                  onClick={() => {
                    if (showNotification) {
                      showNotification('How to Brew & Our Process guide is coming soon! Stay tuned.', 'info');
                    }
                  }}
                  aria-label="How to Brew & Our Process (Coming Soon)"
                  title="How to Brew & Our Process — Coming Soon"
                >
                  <FaMugHot className="about-btn-icon-leading" />
                  <span>How to Brew & Our Process</span>
                  <span className="about-badge-coming-soon">Coming Soon</span>
                </button>
              </div>

            </motion.div>

          </div>
        </div>
      </section>

      {/* Interactive Brewing Guide Modal */}
      <BrewGuideModal
        isOpen={isBrewGuideOpen}
        onClose={() => setIsBrewGuideOpen(false)}
      />
    </>
  );
};

export default About;
