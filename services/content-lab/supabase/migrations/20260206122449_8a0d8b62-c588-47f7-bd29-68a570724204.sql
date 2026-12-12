-- Add target_count column to store the number of entities targeting each country
ALTER TABLE public.countries ADD COLUMN target_count integer DEFAULT 0;

-- Update all countries with the authoritative target counts
UPDATE public.countries SET target_count = CASE name
  WHEN 'Afghanistan' THEN 14
  WHEN 'Albania' THEN 4
  WHEN 'Algeria' THEN 15
  WHEN 'Angola' THEN 6
  WHEN 'Antigua and Barbuda' THEN 1
  WHEN 'Argentina' THEN 25
  WHEN 'Armenia' THEN 7
  WHEN 'Australia' THEN 58
  WHEN 'Austria' THEN 16
  WHEN 'Azerbaijan' THEN 19
  WHEN 'Bahamas' THEN 1
  WHEN 'Bahrain' THEN 35
  WHEN 'Bangladesh' THEN 34
  WHEN 'Barbados' THEN 1
  WHEN 'Belarus' THEN 12
  WHEN 'Belgium' THEN 15
  WHEN 'Belize' THEN 1
  WHEN 'Benin' THEN 1
  WHEN 'Bermuda' THEN 1
  WHEN 'Bhutan' THEN 3
  WHEN 'Bolivia' THEN 5
  WHEN 'Bosnia and Herzegovina' THEN 10
  WHEN 'Botswana' THEN 7
  WHEN 'Brazil' THEN 50
  WHEN 'Brunei' THEN 5
  WHEN 'Bulgaria' THEN 11
  WHEN 'Burkina Faso' THEN 2
  WHEN 'Burundi' THEN 1
  WHEN 'Cambodia' THEN 3
  WHEN 'Cameroon' THEN 8
  WHEN 'Canada' THEN 69
  WHEN 'Cayman Islands' THEN 1
  WHEN 'Central African Republic' THEN 1
  WHEN 'Chad' THEN 1
  WHEN 'Chile' THEN 17
  WHEN 'China' THEN 99
  WHEN 'Colombia' THEN 37
  WHEN 'Comoros' THEN 1
  WHEN 'Congo' THEN 8
  WHEN 'Costa Rica' THEN 9
  WHEN 'Côte d''Ivoire' THEN 10
  WHEN 'Croatia' THEN 4
  WHEN 'Cuba' THEN 3
  WHEN 'Cyprus' THEN 9
  WHEN 'Czech Republic' THEN 16
  WHEN 'Denmark' THEN 17
  WHEN 'Djibouti' THEN 3
  WHEN 'Dominican Republic' THEN 6
  WHEN 'Ecuador' THEN 13
  WHEN 'Egypt' THEN 42
  WHEN 'El Salvador' THEN 11
  WHEN 'Equatorial Guinea' THEN 2
  WHEN 'Eritrea' THEN 3
  WHEN 'Estonia' THEN 15
  WHEN 'Ethiopia' THEN 10
  WHEN 'Finland' THEN 12
  WHEN 'France' THEN 48
  WHEN 'Gabon' THEN 1
  WHEN 'Gambia' THEN 3
  WHEN 'Georgia' THEN 7
  WHEN 'Germany' THEN 55
  WHEN 'Ghana' THEN 16
  WHEN 'Greece' THEN 26
  WHEN 'Guam' THEN 1
  WHEN 'Guatemala' THEN 5
  WHEN 'Guinea' THEN 4
  WHEN 'Guinea-Bissau' THEN 1
  WHEN 'Guyana' THEN 2
  WHEN 'Haiti' THEN 2
  WHEN 'Honduras' THEN 6
  WHEN 'Hong Kong' THEN 20
  WHEN 'Hungary' THEN 17
  WHEN 'Iceland' THEN 5
  WHEN 'India' THEN 93
  WHEN 'Indonesia' THEN 39
  WHEN 'Iran' THEN 20
  WHEN 'Iraq' THEN 20
  WHEN 'Ireland' THEN 15
  WHEN 'Israel' THEN 95
  WHEN 'Italy' THEN 40
  WHEN 'Jamaica' THEN 2
  WHEN 'Japan' THEN 23
  WHEN 'Jordan' THEN 13
  WHEN 'Kazakhstan' THEN 32
  WHEN 'Kenya' THEN 24
  WHEN 'Kosovo' THEN 3
  WHEN 'Kurdistan' THEN 1
  WHEN 'Kuwait' THEN 21
  WHEN 'Kyrgyzstan' THEN 12
  WHEN 'Laos' THEN 2
  WHEN 'Latvia' THEN 13
  WHEN 'Lebanon' THEN 10
  WHEN 'Liberia' THEN 2
  WHEN 'Libya' THEN 13
  WHEN 'Lithuania' THEN 16
  WHEN 'Luxembourg' THEN 5
  WHEN 'Macedonia' THEN 6
  WHEN 'Madagascar' THEN 2
  WHEN 'Malawi' THEN 2
  WHEN 'Malaysia' THEN 35
  WHEN 'Maldives' THEN 4
  WHEN 'Mali' THEN 4
  WHEN 'Malta' THEN 7
  WHEN 'Mauritania' THEN 3
  WHEN 'Mauritius' THEN 4
  WHEN 'Mexico' THEN 68
  WHEN 'Moldova' THEN 6
  WHEN 'Monaco' THEN 2
  WHEN 'Mongolia' THEN 7
  WHEN 'Montenegro' THEN 1
  WHEN 'Morocco' THEN 18
  WHEN 'Mozambique' THEN 1
  WHEN 'Myanmar' THEN 32
  WHEN 'Namibia' THEN 3
  WHEN 'Nauru' THEN 1
  WHEN 'Nepal' THEN 6
  WHEN 'Netherlands' THEN 34
  WHEN 'New Zealand' THEN 19
  WHEN 'Nicaragua' THEN 8
  WHEN 'Niger' THEN 4
  WHEN 'Nigeria' THEN 30
  WHEN 'Norway' THEN 10
  WHEN 'Oman' THEN 21
  WHEN 'Pakistan' THEN 40
  WHEN 'Palestine' THEN 48
  WHEN 'Panama' THEN 10
  WHEN 'Papua New Guinea' THEN 1
  WHEN 'Paraguay' THEN 3
  WHEN 'Peru' THEN 19
  WHEN 'Philippines' THEN 24
  WHEN 'Poland' THEN 20
  WHEN 'Portugal' THEN 16
  WHEN 'Puerto Rico' THEN 1
  WHEN 'Qatar' THEN 35
  WHEN 'Romania' THEN 21
  WHEN 'Russia' THEN 60
  WHEN 'Rwanda' THEN 6
  WHEN 'Saint Kitts and Nevis' THEN 1
  WHEN 'Sao Tome and Principe' THEN 1
  WHEN 'Saudi Arabia' THEN 81
  WHEN 'Senegal' THEN 6
  WHEN 'Serbia' THEN 26
  WHEN 'Seychelles' THEN 4
  WHEN 'Sierra Leone' THEN 6
  WHEN 'Singapore' THEN 46
  WHEN 'Slovakia' THEN 6
  WHEN 'Slovenia' THEN 3
  WHEN 'Solomon Islands' THEN 1
  WHEN 'Somalia' THEN 1
  WHEN 'South Africa' THEN 34
  WHEN 'South Korea' THEN 18
  WHEN 'Spain' THEN 44
  WHEN 'Sri Lanka' THEN 8
  WHEN 'Sudan' THEN 10
  WHEN 'Sweden' THEN 21
  WHEN 'Switzerland' THEN 22
  WHEN 'Syria' THEN 13
  WHEN 'Taiwan' THEN 25
  WHEN 'Tajikistan' THEN 5
  WHEN 'Tanzania' THEN 8
  WHEN 'Thailand' THEN 41
  WHEN 'Timor-Leste' THEN 1
  WHEN 'Togo' THEN 7
  WHEN 'Trinidad and Tobago' THEN 5
  WHEN 'Tunisia' THEN 16
  WHEN 'Turkey' THEN 44
  WHEN 'Turkmenistan' THEN 7
  WHEN 'Uganda' THEN 15
  WHEN 'Ukraine' THEN 19
  WHEN 'United Arab Emirates' THEN 125
  WHEN 'United Kingdom' THEN 110
  WHEN 'United States' THEN 285
  WHEN 'Uruguay' THEN 7
  WHEN 'Uzbekistan' THEN 23
  WHEN 'Venezuela' THEN 15
  WHEN 'Vietnam' THEN 30
  WHEN 'Yemen' THEN 11
  WHEN 'Zambia' THEN 10
  WHEN 'Zimbabwe' THEN 8
  ELSE 0
END;