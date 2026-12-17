import { countForm } from '~/components/ui/message_format'

/** «لا أعضاء»، «عضو واحد»، «عضوان»، «3 أعضاء»، «11 عضوًا»، «100 عضو». */
export function memberCount(count: number) {
  switch (countForm(count)) {
    case 'zero':
      return 'لا أعضاء'
    case 'one':
      return 'عضو واحد'
    case 'two':
      return 'عضوان'
    case 'few':
      return `${count} أعضاء`
    case 'many':
      return `${count} عضوًا`
    default:
      return `${count} عضو`
  }
}
