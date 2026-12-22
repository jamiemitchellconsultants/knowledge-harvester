/** The version of the topic list; a manifest records the version an export used. */
export const TOPICS_VERSION = 1;
/** The ArchitectureTopic values in order, each with its page title and what it asks of a source. */
export const ARCHITECTURE_TOPICS = [
  { id: "identity", title: "Identity", asks: "How are people and other systems identified and signed in?" },
  { id: "storage", title: "Storage", asks: "Where does the system keep its data, and in what form?" },
  { id: "messaging", title: "Messaging", asks: "Which queues, topics or events carry messages, and between which parts?" },
  { id: "scheduling", title: "Scheduling", asks: "What work runs at set times or in batches, and what starts it?" },
  { id: "integration", title: "Integration", asks: "Which other systems does the system exchange data with, and how?" },
  { id: "mobile", title: "Mobile", asks: "What do phones or other mobile devices use, and how do they connect?" },
  { id: "access", title: "Network access", asks: "Which networks, addresses and ports can the system be reached on, and from where?" },
  { id: "scaling", title: "Scaling", asks: "How is the system given more or less capacity?" },
  { id: "availability", title: "Availability", asks: "What keeps the system working when one of its parts fails?" },
  { id: "backup", title: "Backup", asks: "What is copied so that it can be restored, how often, and to where?" },
  { id: "security", title: "Security", asks: "How are data, secrets and permissions protected?" },
  { id: "system", title: "The system and its parts", asks: "What is the system, what is it made of, and how is it built and deployed?" },
  { id: "domain", title: "Business concepts", asks: "Which business concepts does the system handle, and what does it call them?" },
];
/**
 * A topic by id.
 * @param {string} id An ArchitectureTopic.
 * @returns {{id: string, title: string, asks: string}|null} The topic, or null for an unknown id.
 */
export function topicOf(id) {
  return ARCHITECTURE_TOPICS.find((topic) => topic.id === id) ?? null;
}
